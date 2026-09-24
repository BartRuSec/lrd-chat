import { ipcMain } from 'electron';
import type { Model, EndpointCheckResult, ChatMessage, ApiType, AgenticMessage, LlmTool } from '../types.js';
import type { StreamEvent } from '@lrdchat/stream';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';
import { DEFAULT_API_ENDPOINT, DEFAULT_MODEL, DEFAULT_API_TYPE, FETCH_TIMEOUT, MCP_DEFAULT_TOOL_CALLS_PER_TURN, mcpToolCallLimitMessage } from '@lrdchat/constants';
import { mcpManager } from '../mcp/manager.js';
import { outputCandidates, snapshotCandidates, detectProducedArtifacts } from '../mcp/artifacts.js';
import { EmptyMessagesError, NoResponseBodyError, StreamHttpError, toStreamError } from './streamError.js';
import {
  anthropicAuthHeaders,
  buildAnthropicRequestBody,
  getAnthropicChatUrl,
  parseAnthropicSSEData,
  parseAnthropicTitleText,
  parseToolArguments,
  toAnthropicTools,
} from './anthropic.js';

// Streaming keeps a longer inline budget than the probe/listing budget so its
// behavior is unchanged by introducing FETCH_TIMEOUT (15s) for the latter.
const STREAM_FETCH_TIMEOUT = 60000;

/**
 * In-flight generation turns, keyed by session.
 *
 * Registered for the WHOLE turn (not per round): the agentic loop spends most
 * of its wall time inside `mcpManager.callTool`, between rounds, and an entry
 * scoped to a single round leaves `ai:abortStream` with nothing to abort
 * exactly there — Stop would look like it worked while the main process
 * quietly finished the turn.
 */
interface ActiveTurn {
  turnId: string;
  controller: AbortController;
  /** Set only while a round's SSE body is being consumed. */
  reader?: ReadableStreamDefaultReader;
}
const activeTurns: Map<string, ActiveTurn> = new Map();

/** Emits one `StreamEvent` for a session/turn/round onto the single channel. */
export type StreamEmit = (event: StreamEvent) => void;

const TITLE_INSTRUCTION = 'Summarize this chat session as a title. ALWAYS Return ONLY 5-6 words of plain text describing the main topic or the problem it solved. ALWAYS RETURN TITLE. Do NOT answer the question. Use no markdown, no quotes, no bullet points and no sentence punctuation — return just the title.';

function getChatUrl(apiEndpoint: string, apiType: ApiType): string {
  if (apiType === 'anthropic') return getAnthropicChatUrl(apiEndpoint);
  const base = (apiEndpoint || DEFAULT_API_ENDPOINT).replace(/\/+$/, '');
  return `${base}/chat/completions`;
}

function getModelsUrl(apiEndpoint: string): string {
  const base = (apiEndpoint || DEFAULT_API_ENDPOINT).replace(/\/+$/, '');
  return `${base}/models`;
}

function fetchWithTimeout(url: string, options: RequestInit, timeout: number): Promise<Response> {
  const controller = new AbortController();
  const outerSignal = options.signal;
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<Response>((_, reject) => {
    timer = setTimeout(() => {
      // Abort the in-flight fetch so the socket is actually released —
      // a bare Promise.race would leave the request hanging.
      controller.abort();
      reject(new Error(`AI endpoint is not reachable at ${url}. Please check the URL and that the server is running.`));
    }, timeout);
  });
  return Promise.race([
    fetch(url, { ...options, signal: controller.signal }),
    timeoutPromise,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  });
}

/**
 * Build the `Authorization` header map for a bearer credential. Returns an
 * empty map (no header) when no apiKey is supplied, so existing behavior for
 * local backends is unchanged. The key is never interpolated into a string.
 */
function authHeaderMap(apiKey?: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** Result of one model round — the streamed text plus any requested tool calls. */
export interface StreamRoundResult {
  text: string;
  model?: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
}

/**
 * Build the OpenAI `/chat/completions` request body. The `tools` key is
 * included only when non-empty, so a no-MCP request stays byte-identical to
 * the pre-MCP shape (backward compatibility). Shared by the chat stream and
 * title generation — `options` covers the only two ways title generation
 * differs (non-streaming, reasoning off), everything else (model, messages,
 * temperature, maxTokens) is the same config either caller passes in.
 */
export const buildOpenAIRequestBody = (
  messages: AgenticMessage[],
  tools: LlmTool[] | undefined,
  model?: string,
  temperature?: number,
  maxTokens?: number,
  options?: { stream?: boolean; disableThinking?: boolean },
): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    model: model || DEFAULT_MODEL,
    messages,
    temperature: temperature ?? 0.7,
    max_tokens: maxTokens ?? 4096,
    stream: options?.stream ?? true,
  };
  if (tools && tools.length > 0) body.tools = tools;
  // A hybrid-thinking model can otherwise spend its whole response on
  // reasoning and never reach the actual answer — irrelevant for a normal
  // chat turn (the UI shows the thinking phase), but title generation needs
  // the short answer itself.
  if (options?.disableThinking) body.enable_thinking = false;
  return body;
};

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

/** Per-round state for `consumeThinkTags` — reset at the start of each `streamOnce` call. */
export interface ThinkFilterState {
  inThinkTag: boolean;
  /** A tail fragment that might still become `<think>`/`</think>` once more chunks arrive. */
  pendingBuffer: string;
}

export const createThinkFilterState = (): ThinkFilterState => ({ inThinkTag: false, pendingBuffer: '' });

/**
 * Longest suffix of `s` that is also a prefix of `needle` — the largest
 * amount of `s`'s tail that could still turn into `needle` once more text
 * arrives. Used to hold back a chunk-boundary-split tag instead of either
 * emitting a fragment of it as content or matching it too early.
 */
const longestPartialSuffixMatch = (s: string, needle: string): number => {
  const lowerS = s.toLowerCase();
  const max = Math.min(s.length, needle.length - 1);
  for (let len = max; len > 0; len--) {
    if (lowerS.slice(s.length - len) === needle.slice(0, len)) return len;
  }
  return 0;
};

/**
 * Streaming-safe filter for inline `<think>...</think>` markup that some
 * OpenAI-compatible reasoning backends/proxies emit inside `delta.content`
 * instead of the dedicated `reasoning_content` field. Chunk boundaries can
 * split a tag arbitrarily, so this buffers a possible partial match in
 * `state.pendingBuffer` across calls rather than searching each chunk in
 * isolation.
 *
 * `onContent` is called (possibly more than once) with each real-text segment
 * in order — including, in one call, both the tail of a think block AND
 * trailing real content that follows `</think>` in the same chunk.
 * `onThinkStart` fires once per opening tag; nothing calls back on close —
 * the reducer's existing `startContent`-driven "thinking → answer" transition
 * already fires the moment the next real content segment is reported.
 *
 * If the stream ends with a non-tag fragment still held in `pendingBuffer`
 * (checked via `flushPendingContent`), the caller must flush it as ordinary
 * content — otherwise real text that merely resembled the start of a tag
 * (e.g. a literal "<thi" the model wrote) would silently vanish.
 */
export const consumeThinkTags = (
  state: ThinkFilterState,
  rawChunk: string,
  onContent: (text: string) => void,
  onThinkStart: () => void,
): void => {
  let buf = state.pendingBuffer + rawChunk;
  state.pendingBuffer = '';

  while (buf.length > 0) {
    if (!state.inThinkTag) {
      const openIdx = buf.toLowerCase().indexOf(THINK_OPEN);
      if (openIdx === -1) {
        const holdBack = longestPartialSuffixMatch(buf, THINK_OPEN);
        const safe = buf.slice(0, buf.length - holdBack);
        if (safe) onContent(safe);
        state.pendingBuffer = holdBack > 0 ? buf.slice(buf.length - holdBack) : '';
        buf = '';
      } else {
        const before = buf.slice(0, openIdx);
        if (before) onContent(before);
        onThinkStart();
        state.inThinkTag = true;
        buf = buf.slice(openIdx + THINK_OPEN.length);
      }
    } else {
      const closeIdx = buf.toLowerCase().indexOf(THINK_CLOSE);
      if (closeIdx === -1) {
        // Everything here is inside the tag and discarded either way — only
        // hold back a possible partial `</think>` so it can be recognized if
        // completed in a later chunk.
        const holdBack = longestPartialSuffixMatch(buf, THINK_CLOSE);
        state.pendingBuffer = holdBack > 0 ? buf.slice(buf.length - holdBack) : '';
        buf = '';
      } else {
        state.inThinkTag = false;
        buf = buf.slice(closeIdx + THINK_CLOSE.length);
      }
    }
  }
};

/**
 * Flushes a `pendingBuffer` fragment that never completed into a tag by the
 * time the stream ended — it was real content all along. A no-op while still
 * inside an (unterminated) think block, since that content was never meant
 * to reach the answer.
 */
export const flushPendingContent = (state: ThinkFilterState, onContent: (text: string) => void): void => {
  if (!state.inThinkTag && state.pendingBuffer) {
    onContent(state.pendingBuffer);
    state.pendingBuffer = '';
  }
};

export interface StreamOnceOptions {
  sessionId: string;
  messages: AgenticMessage[];
  tools: LlmTool[] | undefined;
  apiEndpoint: string;
  type: ApiType;
  apiKey?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  emit: StreamEmit;
  fetchAbortController: AbortController;
}

/**
 * One model round: POST the (agentic) messages, stream the response, and
 * return the accumulated text plus any requested tool calls.
 *
 * Text and thinking events are emitted LIVE, in every round — including
 * tool-calling rounds. Nothing is buffered here: a round cannot be classified
 * as intermediate before it ends (a model may narrate and only then call a
 * tool), so buffering to hide that narration also withholds the FINAL round,
 * which is the whole answer. The renderer instead drops a round's text once a
 * `tool-call` for that round arrives — see `turnReducer`.
 *
 * Fetch/SSE errors propagate to the caller (`ai:stream` handler); an aborted
 * controller breaks the loop silently.
 */
export const streamOnce = async ({
  sessionId,
  messages,
  tools,
  apiEndpoint,
  type,
  apiKey,
  model,
  temperature,
  maxTokens,
  emit,
  fetchAbortController,
}: StreamOnceOptions): Promise<StreamRoundResult> => {
  const isAnthropic = type === 'anthropic';

  const response = await fetchWithTimeout(getChatUrl(apiEndpoint, type), {
    method: 'POST',
    // Type-aware auth: Anthropic uses x-api-key + anthropic-version;
    // OpenAI uses Authorization: Bearer.
    headers: {
      'Content-Type': 'application/json',
      ...(isAnthropic ? anthropicAuthHeaders(apiKey) : authHeaderMap(apiKey)),
    },
    body: JSON.stringify(
      isAnthropic
        ? buildAnthropicRequestBody({
            model,
            messages,
            temperature,
            maxTokens,
            stream: true,
            tools: tools && tools.length > 0 ? toAnthropicTools(tools) : undefined,
          })
        : buildOpenAIRequestBody(messages, tools, model, temperature, maxTokens),
    ),
    signal: fetchAbortController.signal,
  }, STREAM_FETCH_TIMEOUT);

  if (!response.ok) {
    throw new StreamHttpError(response.status, response.statusText);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new NoResponseBodyError();
  }

  // Hand the reader to the turn entry so `ai:abortStream` can release it.
  const turn = activeTurns.get(sessionId);
  if (turn) turn.reader = reader;

  const decoder = new TextDecoder();
  let text = '';
  let reasoningStarted = false;
  let contentStarted = false;
  let rawBuffer = '';
  // First non-empty chunk-level `model` field seen in the SSE stream —
  // the backend echoes the model it actually served (proxies may omit it).
  let responseModel: string | undefined;
  const toolCalls: StreamRoundResult['toolCalls'] = [];
  // Per-index tool-call accumulators (OpenAI: append deltas; Anthropic:
  // per-index `partial_json` — finalized when the block stops).
  const openaiToolAcc: Map<number, { id: string; name: string; arguments: string }> = new Map();
  const anthropicToolAcc: Map<number, { id: string; name: string; arguments: string }> = new Map();
  // A think block cannot span rounds — each round is its own POST/response.
  const thinkFilter = createThinkFilterState();

  /** Thinking → answer transition, emitted once per round. */
  const startThinking = (): void => {
    if (reasoningStarted) return;
    reasoningStarted = true;
    emit({ type: 'thinking-start' });
  };
  const startContent = (): void => {
    if (contentStarted) return;
    contentStarted = true;
    if (reasoningStarted) emit({ type: 'thinking-end' });
  };

  try {
    while (true) {
      // Check if this stream was aborted
      if (fetchAbortController.signal.aborted) break;

      let done: boolean;
      let value: Uint8Array | undefined;
      try {
        ({ done, value } = await reader.read());
      } catch (error) {
        // When the abort handler releases the reader lock, the in-flight
        // read rejects with a plain TypeError — normalize it to AbortError
        // whenever the stream was aborted so callers can distinguish a
        // user-initiated stop from a real error.
        if (fetchAbortController.signal.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        throw error;
      }
      if (done) break;

      const decoded = decoder.decode(value, { stream: true });
      rawBuffer += decoded;
      const lines = rawBuffer.split('\n');
      rawBuffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;

        const data = trimmed.replace('data: ', '').trim();
        if (data === '[DONE]') continue;

        if (isAnthropic) {
          // Anthropic SSE: message_start / content_block_* / message_stop.
          // parseAnthropicSSEData returns null for unhandled event types
          // (non-tool content_block_start, error, …).
          const d = parseAnthropicSSEData(data);
          if (!d) continue;
          if (d.model && !responseModel) {
            // message_start echoes the model actually served
            responseModel = d.model;
          } else if (d.toolUseStart) {
            anthropicToolAcc.set(d.toolUseStart.index, {
              id: d.toolUseStart.id,
              name: d.toolUseStart.name,
              arguments: '',
            });
          } else if (d.toolUseArgsDelta) {
            const acc = anthropicToolAcc.get(d.toolUseArgsDelta.index);
            if (acc) acc.arguments += d.toolUseArgsDelta.partialJson;
          } else if (d.contentBlockStop) {
            const acc = anthropicToolAcc.get(d.contentBlockStop.index);
            if (acc) {
              toolCalls.push({ id: acc.id, name: acc.name, arguments: acc.arguments });
              anthropicToolAcc.delete(d.contentBlockStop.index);
            }
          } else if (d.thinkingDelta) {
            // thinking phase — signal it, but never include in text
            startThinking();
          } else if (d.textDelta) {
            startContent();
            text += d.textDelta;
            emit({ type: 'text-delta', text: d.textDelta });
          }
          // message_stop — stop consuming lines; the server closes the
          // stream and the outer loop ends on reader `done`.
          if (d.stop) break;
          continue;
        }

        try {
          const parsed = JSON.parse(data);
          if (!responseModel && typeof parsed.model === 'string' && parsed.model) {
            responseModel = parsed.model;
          }
          const delta = parsed.choices?.[0]?.delta as
            | {
                reasoning_content?: string;
                content?: string;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              }
            | undefined;

          // reasoning_content — thinking phase. Never mixed with `content` in
          // the same delta in practice, but some backends batch it together
          // with `tool_calls` — an early `continue` here would silently drop
          // that delta's tool-call accumulation below.
          if (delta?.reasoning_content) {
            startThinking();
          } else if (delta?.content) {
            // Some OpenAI-compatible reasoning backends emit thinking as
            // literal <think>...</think> markup inside `content` instead of
            // `reasoning_content` — filter it out the same way either form
            // arrives, so the UI reacts identically regardless of backend.
            consumeThinkTags(
              thinkFilter,
              delta.content,
              (t) => {
                startContent();
                text += t;
                emit({ type: 'text-delta', text: t });
              },
              startThinking,
            );
          }

          // tool_calls — accumulate per index (id once, name/arguments appended)
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const index = typeof tc.index === 'number' ? tc.index : openaiToolAcc.size;
              const acc = openaiToolAcc.get(index) ?? { id: '', name: '', arguments: '' };
              if (tc.id) acc.id = tc.id;
              if (tc.function?.name) acc.name += tc.function.name;
              if (tc.function?.arguments) acc.arguments += tc.function.arguments;
              openaiToolAcc.set(index, acc);
            }
          }
        } catch {
          // Skip non-JSON lines
        }
      }
    }

    // A fragment held back as a possible partial "<think>"/"</think>" match
    // that never completed by the time the stream ended was real content all
    // along — flush it rather than silently dropping it.
    flushPendingContent(thinkFilter, (t) => {
      startContent();
      text += t;
      emit({ type: 'text-delta', text: t });
    });
  } finally {
    reader.releaseLock();
    const entry = activeTurns.get(sessionId);
    if (entry?.reader === reader) entry.reader = undefined;
  }

  for (const acc of openaiToolAcc.values()) {
    if (acc.name) toolCalls.push({ id: acc.id, name: acc.name, arguments: acc.arguments });
  }

  return { text, model: responseModel, toolCalls };
};

/**
 * Rounds this turn may take, derived from the per-server limits of the
 * exposed servers: each server needs at most `limit` tool-calling rounds
 * in the worst case (one call per round) plus one final answer round.
 * Any unlimited (0) server lifts the cap entirely. No tools → 1.
 */
export const computeTurnRoundBudget = (limits: Map<string, number>): number => {
  if (limits.size === 0) return 1;
  for (const limit of limits.values()) if (limit === 0) return Number.POSITIVE_INFINITY;
  let max = 0;
  for (const limit of limits.values()) if (limit > max) max = limit;
  return max + 1;
};

export function registerAIHandlers(): void {
  ipcMain.on('ai:stream', async (event, { sessionId, turnId, messages, apiEndpoint, temperature, maxTokens, model, apiKey, apiType }: {
    sessionId: string;
    turnId: string;
    messages: ChatMessage[];
    apiEndpoint: string;
    temperature?: number;
    maxTokens?: number;
    model?: string;
    apiKey?: string;
    apiType?: ApiType;
  }) => {
    // Type guard: a missing/legacy value defaults to openai (backward compat).
    const type: ApiType = apiType || DEFAULT_API_TYPE;
    // A closed/hidden window destroys the sender mid-stream; guard every send.
    let round = 0;
    const emit: StreamEmit = (streamEvent) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(STREAM_EVENT_CHANNEL, { sessionId, turnId, round, event: streamEvent });
      }
    };

    const fetchAbortController = new AbortController();
    // Registered for the whole turn — see `activeTurns`. Must happen before
    // the first await so a Stop arriving during attachment-less startup or
    // between rounds always finds an entry to abort.
    activeTurns.set(sessionId, { turnId, controller: fetchAbortController });

    try {
      if (messages.length === 0) {
        throw new EmptyMessagesError();
      }

      // MCP tools (if any connected server exposes them) drive the agentic
      // loop; with none connected the request is byte-identical to pre-MCP.
      const { tools, toolToServer } = mcpManager.getLlmToolsBundle();
      const mcpTools = tools.length > 0 ? tools : undefined;

      // Per-turn, per-server tool-call limits (0 = unlimited). Fresh each turn —
      // the counters reset with the turn, which is the locked unit of the limit.
      const callLimits = mcpManager.getToolCallLimits();
      const roundBudget = computeTurnRoundBudget(callLimits);
      const callsPerServer = new Map<string, number>();

      const workingMessages: AgenticMessage[] = messages.map((m) => ({ ...m, content: m.content ?? '' }));
      let allText = '';
      let responseModel: string | undefined;

      for (round = 0; round < roundBudget; round++) {
        if (fetchAbortController.signal.aborted) break;
        const result = await streamOnce({
          sessionId,
          messages: workingMessages,
          tools: mcpTools,
          apiEndpoint,
          type,
          apiKey,
          model,
          temperature,
          maxTokens,
          emit,
          fetchAbortController,
        });
        if (result.model && !responseModel) responseModel = result.model;

        // A round that produced tool calls is intermediate: its text was the
        // model's "thinking out loud" and is not part of the answer. It has
        // already been streamed live (the round could not be classified any
        // earlier); the renderer drops it when the `tool-call` below lands,
        // and it is excluded from `allText` here.
        if (result.toolCalls.length > 0) {
          // Append the assistant tool-call round, then execute each call.
          workingMessages.push({
            role: 'assistant',
            content: null,
            tool_calls: result.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.arguments },
            })),
          });

          for (const tc of result.toolCalls) {
            if (fetchAbortController.signal.aborted) break;
            // One lookup serves the display name, the server id, and the
            // unqualified tool name — `ToolRoute` already carries them, no
            // second map hit.
            const route = toolToServer.get(tc.name);
            const serverName = route?.name ?? 'unknown';
            const serverId = route?.serverId ?? 'unknown';
            // Display name only: `tc.name` (the qualified `server__tool`
            // form) is what the LLM and `mcpManager.callTool` use to route
            // the call — the UI shows `originalName` since the server is
            // already identified by its own chip, and a rejected/unknown
            // tool (no route) falls back to the qualified name rather than
            // showing nothing.
            const displayToolName = route?.originalName ?? tc.name;
            // The route's server is always in `callLimits` (same bundle set);
            // the fallback is defensive only.
            const limit = route
              ? callLimits.get(serverId) ?? MCP_DEFAULT_TOOL_CALLS_PER_TURN
              : undefined;
            const used = callsPerServer.get(serverId) ?? 0;
            emit({ type: 'tool-call', callId: tc.id, toolName: displayToolName, serverName });
            if (limit !== undefined && limit > 0 && used >= limit) {
              // Over the per-server per-turn limit: don't execute, but report
              // it — the model needs the feedback to wrap the turn up. The
              // rejected call does NOT increment the counter, and `continue`
              // skips only this call (later parallel calls in the round run).
              const errMsg = mcpToolCallLimitMessage(serverName, limit);
              emit({ type: 'tool-result', callId: tc.id, toolName: displayToolName, serverName, status: 'error', error: errMsg });
              workingMessages.push({ role: 'tool', content: `[Tool error] ${errMsg}`, tool_call_id: tc.id });
              continue;
            }
            callsPerServer.set(serverId, used + 1);
            try {
              const args = parseToolArguments(tc.arguments);
              // The app dictates no output directory, so a produced file is
              // noticed only where the model itself said it would write.
              const candidates = outputCandidates(args);
              const before = snapshotCandidates(candidates);
              const toolResult = await mcpManager.callTool(tc.name, args);
              // Stop pressed while the tool was running: the turn is over,
              // so neither the result nor any artifact is reported.
              if (fetchAbortController.signal.aborted) break;
              for (const artifact of detectProducedArtifacts(candidates, before)) {
                emit({ type: 'artifact', ...artifact });
              }
              emit({ type: 'tool-result', callId: tc.id, toolName: displayToolName, serverName, status: 'done', result: toolResult });
              workingMessages.push({ role: 'tool', content: toolResult, tool_call_id: tc.id });
            } catch (error) {
              if (fetchAbortController.signal.aborted) break;
              const errMsg = error instanceof Error ? error.message : String(error);
              emit({ type: 'tool-result', callId: tc.id, toolName: displayToolName, serverName, status: 'error', error: errMsg });
              workingMessages.push({ role: 'tool', content: `[Tool error] ${errMsg}`, tool_call_id: tc.id });
            }
          }
          continue;
        }

        // Final round (no tool calls): its text already streamed live and is
        // the answer the GUI shows and persists.
        allText += result.text;
        break;
      }

      // If aborted, don't send done — GUI already cleared state
      if (fetchAbortController.signal.aborted) return;

      emit({ type: 'done', content: allText, model: responseModel || model || DEFAULT_MODEL });
    } catch (error) {
      const streamError = toStreamError(error);
      // An abort is a user action, not a failure: the GUI already settled the
      // turn, so nothing is reported for it.
      if (streamError.kind === 'aborted' || fetchAbortController.signal.aborted) return;
      console.error('AI stream failed:', streamError.raw);
      emit({ type: 'error', ...streamError });
    } finally {
      // Only clear the entry if it is still ours — a later turn for the same
      // session must not have its abort handle removed by an older one.
      if (activeTurns.get(sessionId)?.turnId === turnId) activeTurns.delete(sessionId);
    }
  });


  // Abort stream event handler — GUI fires this when user clicks Stop.
  // Aborts the whole TURN: the in-flight fetch, the SSE reader if one is
  // open, and (via the shared signal) the agentic loop between rounds.
  ipcMain.on('ai:abortStream', (_event, { sessionId }: { sessionId: string }) => {
    const turn = activeTurns.get(sessionId);
    if (!turn) return;
    turn.controller.abort();
    try {
      turn.reader?.releaseLock();
    } catch {
      // The round's `finally` may have released it already — harmless.
    }
    activeTurns.delete(sessionId);
  });

  // Generic model listing — uses the PASSED apiEndpoint (fixed the hardcoded
  // DEFAULT_API_ENDPOINT bug) and an optional Authorization header.
  // Generic model listing — identical `GET {base}/models` + `data[].id` shape
  // for BOTH api types (no Anthropic-specific listing shape); only the auth
  // header scheme differs (x-api-key vs Bearer).
  ipcMain.handle('ai:getModels', async (_event, apiEndpoint: string, apiKey?: string, apiType?: ApiType): Promise<Model[]> => {
    try {
      const type: ApiType = apiType || DEFAULT_API_TYPE;
      const auth = type === 'anthropic' ? anthropicAuthHeaders(apiKey) : authHeaderMap(apiKey);
      const options: RequestInit = Object.keys(auth).length > 0 ? { headers: auth } : {};
      const response = await fetchWithTimeout(getModelsUrl(apiEndpoint), options, FETCH_TIMEOUT);
      if (!response.ok) {
        throw new Error(`Failed to fetch models: ${response.status} ${response.statusText}`);
      }
      const data = await response.json();
      return (data.data || []).map((m: { id: string; name?: string; owned_by?: string; max_context_tokens?: number }) => ({
        id: m.id,
        name: m.name || m.id,
        ownedBy: m.owned_by || '',
        maxContextTokens: m.max_context_tokens,
      }));
    } catch (error) {
      throw new Error(`Failed to fetch models from the AI endpoint: ${error}`);
    }
  });

  // Generate session title via non-streaming LLM call — PASSED apiEndpoint + auth.
// Derive a session title from raw AI content. Reasoning models often return a
// full answer instead of a concise title, so we take the first sentence, strip
// markdown/fences/bullets, and cap at 125 chars. Returns 'New Chat' if empty.
const extractTitle = (raw: string): string => {
  if (!raw) return 'New Chat';
  const text = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\n/g, ' ')
    .replace(/\*\*[^*]*\*\*/g, '')
    .replace(/`[^`]*`/g, '')
    .replace(/^\s*#{1,6}\s*/g, '')
    .replace(/^\s*[-*+>\s]+/g, '');
  const firstSentence = text.split(/[.!?]/)[0] ?? text;
  const cleaned = firstSentence.replace(/^["']/, '').replace(/["']$/, '').trim();
  if (cleaned.length > 125) {
    const cut = cleaned.slice(0, 125).lastIndexOf(' ');
    return (cut > 0 ? cleaned.slice(0, cut) : cleaned).trim() || 'New Chat';
  }
  return cleaned || 'New Chat';
};

  ipcMain.handle('ai:generateTitle', async (_event, params: {
    userMessage: string;
    aiResponse: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }): Promise<string> => {
    try {
      const { userMessage, aiResponse, apiEndpoint, model, systemPrompt, temperature, maxTokens, apiKey } = params;
      const type: ApiType = params.apiType || DEFAULT_API_TYPE;

      const titleMessages: ChatMessage[] = [];
      if (systemPrompt) {
        titleMessages.push({ role: 'system', content: systemPrompt });
      }
      titleMessages.push({ role: 'system', content: TITLE_INSTRUCTION });
      if (userMessage) {
        titleMessages.push({ role: 'user', content: userMessage });
      }
      if (aiResponse) {
        titleMessages.push({ role: 'assistant', content: aiResponse });
      }

      // Same request-building config as a normal chat turn (model, temperature,
      // maxTokens all flow through unchanged from the caller's settings) — the
      // only difference from a regular turn is disabling reasoning, since a
      // title has no UI to show a thinking phase in and needs the short answer
      // itself, not the model's chain of thought.
      if (type === 'anthropic') {
        // Anthropic: POST {base}/messages, system hoisted to the top level by
        // buildAnthropicRequestBody; the title is content[0].text.
        const response = await fetchWithTimeout(getChatUrl(apiEndpoint, 'anthropic'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...anthropicAuthHeaders(apiKey) },
          body: JSON.stringify(
            buildAnthropicRequestBody({
              model,
              messages: titleMessages,
              temperature: temperature ?? 0.3,
              maxTokens,
              stream: false,
              thinking: { type: 'disabled' },
            }),
          ),
        }, FETCH_TIMEOUT);
        if (!response.ok) {
          throw new Error(`AI endpoint returned ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        return extractTitle(parseAnthropicTitleText(data));
      }

      const response = await fetchWithTimeout(getChatUrl(apiEndpoint, 'openai'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaderMap(apiKey) },
        body: JSON.stringify(
          buildOpenAIRequestBody(titleMessages, undefined, model, temperature ?? 0.3, maxTokens, {
            stream: false,
            disableThinking: true,
          }),
        ),
      }, FETCH_TIMEOUT);

      if (!response.ok) {
        throw new Error(`AI endpoint returned ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      return extractTitle(data.choices?.[0]?.message?.content ?? '');
    } catch (error) {
      console.error('Title generation failed:', error);
      throw error;
    }
  });

  // Authoritative capability probe (F3/F4/F6). The IPC handler is the SOLE
  // owner of HTTP-status → errorKind categorization.
  ipcMain.handle('ai:testConnection', async (_event, { apiEndpoint, apiKey, apiType }: { apiEndpoint: string; apiKey?: string; apiType?: ApiType }): Promise<EndpointCheckResult> => {
    // Type guard: a missing/legacy value defaults to openai (backward compat).
    const type: ApiType = apiType || DEFAULT_API_TYPE;
    // (a) URL parse — authoritative invalid-url. No fetch performed.
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(apiEndpoint);
    } catch {
      return { ok: false, compatible: false, errorKind: 'invalid-url' };
    }
    void parsedUrl;
    // Type-aware auth: Anthropic uses x-api-key + anthropic-version; OpenAI
    // uses Authorization: Bearer. The probe shape (GET /models) is identical.
    const headers: Record<string, string> = type === 'anthropic' ? anthropicAuthHeaders(apiKey) : authHeaderMap(apiKey);

    // (b) GET <base>/models with FETCH_TIMEOUT budget.
    let listResp: Response;
    try {
      listResp = await fetchWithTimeout(getModelsUrl(apiEndpoint), Object.keys(headers).length > 0 ? { headers } : {}, FETCH_TIMEOUT);
    } catch {
      return { ok: false, compatible: false, errorKind: 'unreachable' };   // network/timeout
    }
    if (!listResp.ok) {
      const kind: EndpointCheckResult['errorKind'] = listResp.status === 401 || listResp.status === 403 ? 'auth-required' : 'not-compatible';
      return { ok: false, compatible: false, errorKind: kind };
    }

    // (c) Compatible-shaped body check: data[] entries with id.
    let body: { data?: Array<{ id?: unknown; name?: unknown; owned_by?: unknown; max_context_tokens?: unknown }> } | null;
    try {
      body = (await listResp.json()) as { data?: Array<{ id?: unknown; name?: unknown; owned_by?: unknown; max_context_tokens?: unknown }> } | null;
    } catch {
      return { ok: false, compatible: false, errorKind: 'not-compatible' };
    }
    const list = Array.isArray(body?.data) ? body.data : null;
    // A single valid `{ id }` entry is sufficient to prove compatibility (some),
    // so a few id-less entries in the array don't false-flag a real backend.
    if (!list || list.length === 0 || !list.some((m) => typeof m.id === 'string')) {
      return { ok: false, compatible: false, errorKind: 'not-compatible' };
    }
    const models: Model[] = list.map((m) => ({ id: m.id as string, name: (m.name as string) || m.id as string, ownedBy: (m.owned_by as string) || '', maxContextTokens: m.max_context_tokens as number | undefined }));

    return { ok: true, compatible: true, models };
  });
}

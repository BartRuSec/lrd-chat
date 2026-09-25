import { ipcMain } from 'electron';
import {
  streamText,
  generateText,
  wrapLanguageModel,
  extractReasoningMiddleware,
  stepCountIs,
  isLoopFinished,
  type LanguageModel,
  type ModelMessage,
  type UserContent,
} from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { ChatMessage, ChatContentPart, ApiType } from '../types.js';
import type { StreamEvent } from '@lrdchat/stream';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';
import { DEFAULT_API_ENDPOINT, DEFAULT_MODEL, DEFAULT_API_TYPE, computeReasoningBudget } from '@lrdchat/constants';
import { mcpManager } from '../mcp/manager.js';
import { buildAiSdkTools } from './mcpToolSet.js';
import { EmptyMessagesError, toStreamError } from './streamError.js';
import { registerAIEndpointProbeHandlers } from './aiEndpointProbes.js';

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
}
const activeTurns: Map<string, ActiveTurn> = new Map();

/** Emits one `StreamEvent` for a session/turn/round onto the single channel. */
export type StreamEmit = (event: StreamEvent) => void;

const TITLE_INSTRUCTION = 'Summarize this chat session as a title. ALWAYS Return ONLY 5-6 words of plain text describing the main topic or the problem it solved. ALWAYS RETURN TITLE. Do NOT answer the question. Use no markdown, no quotes, no bullet points and no sentence punctuation — return just the title.';

/**
 * `@ai-sdk/anthropic` throws (`LoadAPIKeyError`) when constructing a request
 * with no `apiKey` and no `ANTHROPIC_API_KEY` environment variable — unlike
 * the old hand-rolled path, which simply omitted `x-api-key` for a keyless
 * local backend (`anthropicAuthHeaders`). This placeholder satisfies that
 * check; `stripPlaceholderAuthHeader` below removes the resulting header
 * again before the request actually goes over the wire, so a keyless local
 * backend still sees no `x-api-key` header at all.
 */
const ANTHROPIC_NO_AUTH_PLACEHOLDER = 'lrd-chat-no-auth-configured';

const stripPlaceholderAuthHeader: typeof fetch = (input, init) => {
  if (!init?.headers) return fetch(input, init);
  const headers = new Headers(init.headers);
  headers.delete('x-api-key');
  return fetch(input, { ...init, headers });
};

/** `data:<mediaType>;base64,<data>` — attachment parts are always built this way. */
const DATA_URL_PATTERN = /^data:([^;,]+);base64,(.+)$/;

const toModelUserContent = (content: string | ChatContentPart[]): UserContent => {
  if (typeof content === 'string') return content;
  const parts: Extract<UserContent, unknown[]> = [];
  for (const part of content) {
    if (part.type === 'text') {
      parts.push({ type: 'text', text: part.text });
      continue;
    }
    const match = DATA_URL_PATTERN.exec(part.image_url.url);
    if (match) {
      parts.push({ type: 'file', data: match[2], mediaType: match[1] });
    } else {
      parts.push({ type: 'file', data: new URL(part.image_url.url), mediaType: 'image/*' });
    }
  }
  return parts;
};

/** A system/assistant message's text — parts content joins its text parts. */
const toMessageText = (content: string | ChatContentPart[]): string => {
  if (typeof content === 'string') return content;
  return content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
};

/**
 * Converts the plain `ChatMessage[]` history into `ai` SDK `ModelMessage[]`.
 * Unlike the old agentic working set (`AgenticMessage[]`), there is no
 * `tool`/tool-calling-`assistant` shape to convert here — `streamText`'s own
 * multi-step loop manages those messages internally across rounds; this only
 * ever sees the system/user/assistant history the caller passed in.
 */
export const toModelMessages = (messages: ChatMessage[]): ModelMessage[] =>
  messages.map((m): ModelMessage => {
    if (m.role === 'system') return { role: 'system', content: toMessageText(m.content) };
    if (m.role === 'user') return { role: 'user', content: toModelUserContent(m.content) };
    return { role: 'assistant', content: toMessageText(m.content) };
  });

/**
 * Resolves the `ai` SDK language model for the configured backend. OpenAI-
 * compatible responses are wrapped with `extractReasoningMiddleware` to
 * strip inline `<think>...</think>` markup some reasoning backends/proxies
 * emit inside plain text instead of a dedicated reasoning field — native
 * `reasoning_content`-style reasoning is expected to already surface as a
 * proper reasoning part through the provider itself.
 */
export const buildLanguageModel = (type: ApiType, apiEndpoint: string, apiKey: string | undefined, model: string | undefined): LanguageModel => {
  const modelId = model || DEFAULT_MODEL;
  const baseURL = (apiEndpoint || DEFAULT_API_ENDPOINT).replace(/\/+$/, '');
  if (type === 'anthropic') {
    const anthropic = createAnthropic({
      baseURL,
      apiKey: apiKey || ANTHROPIC_NO_AUTH_PLACEHOLDER,
      fetch: apiKey ? undefined : stripPlaceholderAuthHeader,
    });
    return anthropic(modelId);
  }
  const openaiCompatible = createOpenAICompatible({ name: 'lrd-chat', baseURL, apiKey });
  return wrapLanguageModel({ model: openaiCompatible(modelId), middleware: extractReasoningMiddleware({ tagName: 'think' }) });
};

/**
 * A minimal structural stand-in for the `ai` SDK's own (unexported)
 * `ProviderOptions` type (`Record<string, JSONObject>`). An explicit return
 * type is required here — without one, TS infers a "weak" union across this
 * function's branches (each missing key typed as `?: undefined`), which
 * fails the SDK's index-signature type at the `streamText` call site.
 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
type ReasoningProviderOptions = Record<string, Record<string, JsonValue>>;

/**
 * `providerOptions` for the live chat stream, driven by the composer's
 * optional per-message reasoning toggle (`ChatInput`'s reasoning icon,
 * gated behind `Settings.reasoningControlEnabled`). `undefined` means no
 * explicit override — identical to the request this app sent before the
 * toggle existed. There is no model-capability detection: this is sent
 * regardless of whether the selected model actually reasons, and a model
 * that doesn't just ignores it.
 */
export const buildReasoningProviderOptions = (
  type: ApiType,
  reasoningEnabled: boolean | undefined,
  maxOutputTokens: number,
): ReasoningProviderOptions | undefined => {
  if (reasoningEnabled === undefined) return undefined;
  if (type === 'anthropic') {
    return {
      anthropic: {
        thinking: reasoningEnabled
          ? { type: 'enabled', budgetTokens: computeReasoningBudget(maxOutputTokens) }
          : { type: 'disabled' },
      },
    };
  }
  return { lrdChat: { enable_thinking: reasoningEnabled } };
};

/**
 * Rounds this turn may take — a backstop cap, not the primary limit
 * enforcement (see `prepareStep` in `registerAIHandlers`, which stops
 * offering an exhausted server's tools before the budget matters). Worst
 * case the model round-robins across every exposed server, one call per
 * step, until each server independently hits its own limit, plus one final
 * answer step: `sum(limits) + 1`. Any unlimited (0) server lifts the cap
 * entirely. No tools → 1.
 */
export const computeTurnRoundBudget = (limits: Map<string, number>): number => {
  if (limits.size === 0) return 1;
  for (const limit of limits.values()) if (limit === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (const limit of limits.values()) sum += limit;
  return sum + 1;
};

export function registerAIHandlers(): void {
  ipcMain.on('ai:stream', async (event, { sessionId, turnId, messages, apiEndpoint, temperature, maxTokens, model, apiKey, apiType, reasoningEnabled }: {
    sessionId: string;
    turnId: string;
    messages: ChatMessage[];
    apiEndpoint: string;
    temperature?: number;
    maxTokens?: number;
    model?: string;
    apiKey?: string;
    apiType?: ApiType;
    reasoningEnabled?: boolean;
  }) => {
    // Type guard: a missing/legacy value defaults to openai (backward compat).
    const type: ApiType = apiType || DEFAULT_API_TYPE;
    // Round = step index, bumped on the stream's `start-step` part — same
    // meaning `StreamEnvelope.round` always had, which `turnReducer` (GUI)
    // relies on to scope its preamble-retraction logic per round.
    let round = -1;
    const emit: StreamEmit = (streamEvent) => {
      // A closed/hidden window destroys the sender mid-stream; guard every send.
      if (!event.sender.isDestroyed()) {
        event.sender.send(STREAM_EVENT_CHANNEL, { sessionId, turnId, round: Math.max(round, 0), event: streamEvent });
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

      // MCP tools (if any connected server exposes them) drive `streamText`'s
      // own multi-step tool loop; with none connected the request carries no
      // `tools` key at all (same backward-compat intent as the old
      // `buildOpenAIRequestBody`).
      const { tools: mcpTools, activeToolNames } = buildAiSdkTools(emit);
      const hasTools = Object.keys(mcpTools).length > 0;

      // Per-turn round budget derived from the per-server tool-call limits
      // (0 = unlimited). Fresh each turn via `buildAiSdkTools`'s own closed-
      // over counters — the limit resets with the turn. This is now a
      // backstop, not the primary limit enforcement: `prepareStep` below
      // stops offering an exhausted server's tools to the model before it
      // can retry, so a legitimate multi-server turn should finish well
      // before this budget is ever reached.
      const roundBudget = computeTurnRoundBudget(mcpManager.getToolCallLimits());

      const languageModel = buildLanguageModel(type, apiEndpoint, apiKey, model);

      let reasoningStarted = false;
      let contentStarted = false;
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

      const result = streamText({
        model: languageModel,
        messages: toModelMessages(messages),
        // Our `ChatMessage[]` history carries `system` inline (possibly more
        // than one, or after a `user` message) rather than as a separate
        // top-level instructions field — allow it rather than restructuring
        // the conversion.
        allowSystemInMessages: true,
        tools: hasTools ? mcpTools : undefined,
        // Narrows the tools offered each step to those whose server hasn't
        // hit its per-turn limit yet. Once every connected server is
        // exhausted this resolves to `[]`, which `ai` turns into no `tools`
        // key at all for that step's request — the model then necessarily
        // finishes with a non-tool-call reason and the loop ends there,
        // rather than the model retrying an exhausted tool and getting
        // rejected over and over until `stopWhen` finally cuts it off.
        prepareStep: hasTools
          ? () => {
              const activeTools = activeToolNames();
              return activeTools ? { activeTools } : {};
            }
          : undefined,
        stopWhen: roundBudget === Number.POSITIVE_INFINITY ? isLoopFinished() : stepCountIs(roundBudget),
        // Anthropic rejects a custom temperature (and top_p) whenever
        // extended thinking is explicitly enabled — it requires exactly 1.
        temperature: type === 'anthropic' && reasoningEnabled === true ? 1 : temperature ?? 0.7,
        maxOutputTokens: maxTokens ?? 4096,
        providerOptions: buildReasoningProviderOptions(type, reasoningEnabled, maxTokens ?? 4096),
        abortSignal: fetchAbortController.signal,
        // `firstChunkMs` is the correct analogue of the old
        // `fetchWithTimeout(..., STREAM_FETCH_TIMEOUT)`: it only bounds how
        // long we wait for the backend to start responding at all. A bare
        // `AbortSignal.timeout(...)` combined into `abortSignal` (tried
        // first) is WRONG here — it caps the WHOLE multi-round turn's total
        // generation time, silently killing any answer that takes longer
        // than 60s to finish streaming (no `done`, no `error` — the GUI just
        // spins on "Generating..." forever). `totalMs`/`stepMs`/`chunkMs` are
        // deliberately left unset — nothing should cap an in-progress stream
        // that is still receiving tokens.
        timeout: { firstChunkMs: STREAM_FETCH_TIMEOUT },
      });

      for await (const part of result.fullStream) {
        if (fetchAbortController.signal.aborted) break;
        switch (part.type) {
          case 'start-step':
            round += 1;
            reasoningStarted = false;
            contentStarted = false;
            break;
          case 'reasoning-delta':
            startThinking();
            break;
          case 'text-delta':
            startContent();
            emit({ type: 'text-delta', text: part.text });
            break;
          case 'abort':
            // A user Stop (or the inline timeout) tore the call down — the
            // GUI already settled the turn locally, so nothing more is sent.
            return;
          case 'error':
            throw part.error;
          default:
            break;
        }
      }

      // If aborted, don't send done — GUI already cleared state.
      if (fetchAbortController.signal.aborted) return;

      const finalStep = await result.finalStep;
      const responseModel = finalStep.response?.modelId || model || DEFAULT_MODEL;
      const finalText = await result.text;
      emit({ type: 'done', content: finalText, model: responseModel });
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
  // Aborts the whole TURN via the shared signal: the in-flight request, and
  // (between/inside tool calls) `streamText`'s own multi-step loop.
  ipcMain.on('ai:abortStream', (_event, { sessionId }: { sessionId: string }) => {
    const turn = activeTurns.get(sessionId);
    if (!turn) return;
    turn.controller.abort();
    activeTurns.delete(sessionId);
  });

  // Derive a session title from raw AI content. Reasoning models often return
  // a full answer instead of a concise title, so we take the first sentence,
  // strip markdown/fences/bullets, and cap at 125 chars. Returns 'New Chat'
  // if empty.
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

  // Generate session title via a non-streaming LLM call, through the same
  // `buildLanguageModel` the chat stream uses — one provider-resolution path
  // for every kind of generation, not a second hand-rolled request/response
  // shape per backend.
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

      const result = await generateText({
        model: buildLanguageModel(type, apiEndpoint, apiKey, model),
        messages: toModelMessages(titleMessages),
        allowSystemInMessages: true,
        temperature: temperature ?? 0.3,
        maxOutputTokens: maxTokens ?? 4096,
        // A hybrid-thinking model can otherwise spend its whole response on
        // reasoning and never reach the actual answer — irrelevant for a
        // normal chat turn (the UI shows the thinking phase), but a title has
        // no UI to show one in and needs the short answer itself. Anthropic
        // has a native `thinking` provider option for this; OpenAI-compatible
        // reasoning backends/proxies conventionally key it off `enable_thinking`
        // in the request body, forwarded verbatim via `providerOptions`.
        providerOptions:
          type === 'anthropic'
            ? { anthropic: { thinking: { type: 'disabled' } } }
            : { lrdChat: { enable_thinking: false } },
      });

      return extractTitle(result.text);
    } catch (error) {
      console.error('Title generation failed:', error);
      throw error;
    }
  });

  registerAIEndpointProbeHandlers();
}

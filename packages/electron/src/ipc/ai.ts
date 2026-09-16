import { ipcMain } from 'electron';
import type { Model, EndpointCheckResult, ChatMessage, ApiType, AgenticMessage, LlmTool } from '../types.js';
import { DEFAULT_API_ENDPOINT, DEFAULT_MODEL, DEFAULT_API_TYPE, FETCH_TIMEOUT, MCP_MAX_AGENTIC_ROUNDS } from '@lrdchat/constants';
import { mcpManager } from '../mcp/manager.js';
import { outputCandidates, snapshotCandidates, detectProducedArtifacts } from '../mcp/artifacts.js';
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

// Track active stream readers for abort capability
const activeStreamReaders: Map<string, { reader: ReadableStreamDefaultReader; controller: AbortController }> = new Map();

const TITLE_INSTRUCTION =
  'Generate a concise title (max 6 words) for this chat session based on the users first message. Return only the title, nothing else.';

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
 * the pre-MCP shape (backward compatibility).
 */
export const buildOpenAIRequestBody = (
  messages: AgenticMessage[],
  tools: LlmTool[] | undefined,
  model?: string,
  temperature?: number,
  maxTokens?: number,
): Record<string, unknown> => {
  const body: Record<string, unknown> = {
    model: model || DEFAULT_MODEL,
    messages,
    temperature: temperature ?? 0.7,
    max_tokens: maxTokens ?? 4096,
    stream: true,
  };
  if (tools && tools.length > 0) body.tools = tools;
  return body;
};

/**
 * One model round: POST the (agentic) messages, stream the response, and
 * return the accumulated text plus any requested tool calls. Sends
 * `ai:stream-chunk` / `ai:stream-thinking` / `ai:stream-thinking-done` as
 * deltas arrive. Fetch/SSE errors propagate to the caller (`ai:stream`
 * handler); an aborted controller breaks the loop silently.
 */
export const streamOnce = async (
  sessionId: string,
  messages: AgenticMessage[],
  tools: LlmTool[] | undefined,
  apiEndpoint: string,
  type: ApiType,
  apiKey: string | undefined,
  model: string | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined,
  send: (channel: string, payload: unknown) => void,
  fetchAbortController: AbortController,
): Promise<StreamRoundResult> => {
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
    throw new Error(`AI endpoint returned ${response.status} ${response.statusText}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('No response body reader');
  }

  // Register reader for potential abort
  activeStreamReaders.set(sessionId, { reader, controller: fetchAbortController });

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
            if (!reasoningStarted) {
              reasoningStarted = true;
              send('ai:stream-thinking', { sessionId });
            }
          } else if (d.textDelta) {
            if (reasoningStarted && !contentStarted) {
              contentStarted = true;
              send('ai:stream-thinking-done', { sessionId });
            }
            if (!contentStarted) {
              contentStarted = true;
            }
            text += d.textDelta;
            send('ai:stream-chunk', { sessionId, chunk: d.textDelta });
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

          // reasoning_content — thinking phase
          if (delta?.reasoning_content) {
            if (!reasoningStarted) {
              reasoningStarted = true;
              send('ai:stream-thinking', { sessionId });
            }
            // Don't include reasoning in text
            continue;
          }

          // content — actual response
          if (delta?.content) {
            if (reasoningStarted && !contentStarted) {
              contentStarted = true;
              send('ai:stream-thinking-done', { sessionId });
            }
            if (!contentStarted) {
              contentStarted = true;
            }
            text += delta.content;
            send('ai:stream-chunk', { sessionId, chunk: delta.content });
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
  } finally {
    reader.releaseLock();
    activeStreamReaders.delete(sessionId);
  }

  for (const acc of openaiToolAcc.values()) {
    if (acc.name) toolCalls.push({ id: acc.id, name: acc.name, arguments: acc.arguments });
  }

  return { text, model: responseModel, toolCalls };
};

export function registerAIHandlers(): void {
  ipcMain.on('ai:stream', async (event, { sessionId, messages, apiEndpoint, temperature, maxTokens, model, apiKey, apiType }: {
    sessionId: string;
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
    const send = (channel: string, payload: unknown): void => {
      if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
    };
    try {
      if (messages.length === 0) {
        send('ai:stream-error', { sessionId, error: 'Empty messages array' });
        return;
      }

      const fetchAbortController = new AbortController();
      // MCP tools (if any connected server exposes them) drive the agentic
      // loop; with none connected the request is byte-identical to pre-MCP.
      const { tools, toolToServer } = mcpManager.getLlmToolsBundle();
      const mcpTools = tools.length > 0 ? tools : undefined;

      const workingMessages: AgenticMessage[] = messages.map((m) => ({ ...m, content: m.content ?? '' }));
      let allText = '';
      let responseModel: string | undefined;

      for (let round = 0; round < MCP_MAX_AGENTIC_ROUNDS; round++) {
        if (fetchAbortController.signal.aborted) break;
        const result = await streamOnce(
          sessionId,
          workingMessages,
          mcpTools,
          apiEndpoint,
          type,
          apiKey,
          model,
          temperature,
          maxTokens,
          send,
          fetchAbortController,
        );
        allText += result.text;
        if (result.model && !responseModel) responseModel = result.model;
        if (result.toolCalls.length === 0 || fetchAbortController.signal.aborted) break;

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
          const serverName = toolToServer.get(tc.name)?.name ?? 'unknown';
          send('ai:stream-tool-call', {
            sessionId,
            callId: tc.id,
            toolName: tc.name,
            serverName,
            status: 'calling',
          });
          try {
            const args = parseToolArguments(tc.arguments);
            // The app dictates no output directory, so a produced file is
            // noticed only where the model itself said it would write.
            const candidates = outputCandidates(args);
            const before = snapshotCandidates(candidates);
            const toolResult = await mcpManager.callTool(tc.name, args);
            for (const artifact of detectProducedArtifacts(candidates, before)) {
              send('ai:stream-artifact', { sessionId, ...artifact });
            }
            send('ai:stream-tool-result', {
              sessionId,
              callId: tc.id,
              toolName: tc.name,
              serverName,
              status: 'done',
              result: toolResult,
            });
            workingMessages.push({ role: 'tool', content: toolResult, tool_call_id: tc.id });
          } catch (error) {
            const errMsg = error instanceof Error ? error.message : String(error);
            send('ai:stream-tool-result', {
              sessionId,
              callId: tc.id,
              toolName: tc.name,
              serverName,
              status: 'error',
              error: errMsg,
            });
            workingMessages.push({ role: 'tool', content: `[Tool error] ${errMsg}`, tool_call_id: tc.id });
          }
        }
      }

      // If aborted, don't send stream-done — GUI already cleared state
      if (fetchAbortController.signal.aborted) return;

      send('ai:stream-done', { sessionId, content: allText, model: responseModel || model || DEFAULT_MODEL });
    } catch (error) {
      // If aborted, don't send error — the GUI already cleared state
      if (error instanceof DOMException && error.name === 'AbortError') return;
      send('ai:stream-error', { sessionId, error: String(error) });
    }
  });


  // Abort stream event handler — GUI fires this when user clicks Stop
  ipcMain.on('ai:abortStream', (_event, { sessionId }: { sessionId: string }) => {
    const readerData = activeStreamReaders.get(sessionId);
    if (readerData) {
      readerData.controller.abort();
      readerData.reader.releaseLock();
      activeStreamReaders.delete(sessionId);
    }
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
  ipcMain.handle('ai:generateTitle', async (_event, params: {
    userMessage: string;
    apiEndpoint: string;
    model: string;
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    apiKey?: string;
    apiType?: ApiType;
  }): Promise<string> => {
    try {
      const { userMessage, apiEndpoint, model, systemPrompt, temperature, maxTokens, apiKey } = params;
      const type: ApiType = params.apiType || DEFAULT_API_TYPE;

      const titleMessages: ChatMessage[] = [];
      if (systemPrompt) {
        titleMessages.push({ role: 'system', content: systemPrompt });
      }
      titleMessages.push({ role: 'system', content: TITLE_INSTRUCTION });
      titleMessages.push({ role: 'user', content: userMessage });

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
              maxTokens: maxTokens ?? 30,
              stream: false,
            }),
          ),
        }, FETCH_TIMEOUT);
        if (!response.ok) {
          throw new Error(`AI endpoint returned ${response.status} ${response.statusText}`);
        }
        const data = await response.json();
        const title = parseAnthropicTitleText(data).trim() || 'New Chat';
        const cleaned = title.replace(/^["']/, '').replace(/["']$/, '').replace(/[.!?]+$/, '');
        return cleaned || 'New Chat';
      }

      const response = await fetchWithTimeout(getChatUrl(apiEndpoint, 'openai'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaderMap(apiKey) },
        body: JSON.stringify({
          model,
          messages: titleMessages,
          temperature: temperature ?? 0.3,
          max_tokens: maxTokens ?? 30,
          stream: false,
        }),
      }, FETCH_TIMEOUT);

      if (!response.ok) {
        throw new Error(`AI endpoint returned ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      const title = data.choices?.[0]?.message?.content?.trim() || 'New Chat';

      // Clean up title: remove leading/trailing quotes, trailing punctuation
      const cleaned = title.replace(/^["']/, '').replace(/["']$/, '').replace(/[.!?]+$/, '');

      return cleaned || 'New Chat';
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

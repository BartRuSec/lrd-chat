import type { AgenticMessage, ChatContentPart, LlmTool } from '../types.js';
import { ANTHROPIC_VERSION, DEFAULT_API_ENDPOINT, DEFAULT_MODEL } from '@lrdchat/constants';

/**
 * Anthropic Messages API helpers — pure functions (no IPC, no fetch) so they
 * are unit-testable in isolation. The `ai:stream` / `ai:generateTitle`
 * handlers in `ai.ts` branch on `apiType === 'anthropic'` and delegate here.
 */

/** Anthropic image source — base64 data (our parts are always data URLs) or
 * a best-effort `url` source for anything else. */
export type AnthropicImageSource =
  | { type: 'base64'; media_type: string; data: string }
  | { type: 'url'; url: string };

/** One Anthropic content block. */
export type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: AnthropicImageSource }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

/** The relevant fields parsed from a single Anthropic SSE `data:` line. */
export interface AnthropicSSEParse {
  model?: string;
  textDelta?: string;
  thinkingDelta?: string;
  stop?: boolean;
  /** `content_block_start` for a `tool_use` block. */
  toolUseStart?: { index: number; id: string; name: string };
  /** `content_block_delta` with `input_json_delta` (raw partial JSON). */
  toolUseArgsDelta?: { index: number; partialJson: string };
  /** `content_block_stop` — finalizes the block at this index. */
  contentBlockStop?: { index: number };
  /** `message_delta` stop reason (`end_turn` / `tool_use` / …). */
  stopReason?: string;
}

/** `data:<mediaType>;base64,<data>` — our parts are always built this way. */
const DATA_URL_PATTERN = /^data:([^;,]+);base64,(.+)$/;

/** `{base}/messages` for the Anthropic path (no trailing-slash issues). */
export const getAnthropicChatUrl = (apiEndpoint: string): string => {
  const base = (apiEndpoint || DEFAULT_API_ENDPOINT).replace(/\/+$/, '');
  return `${base}/messages`;
};

/**
 * Auth header map for the Anthropic API — `x-api-key` + `anthropic-version`
 * (NOT `Authorization: Bearer`). Without a key only the version header is
 * sent, so local backends keep working unchanged.
 */
export const anthropicAuthHeaders = (apiKey?: string): Record<string, string> => ({
  'anthropic-version': ANTHROPIC_VERSION,
  ...(apiKey ? { 'x-api-key': apiKey } : {}),
});

/**
 * Convert a `ChatContentPart[]` (or plain string) into Anthropic content
 * blocks. `image_url` data URLs become base64 `image` blocks; any other URL
 * degrades to a `url` source (best-effort). An empty part list → `''`.
 */
export const toAnthropicContent = (
  content: string | ChatContentPart[],
): string | AnthropicContentBlock[] => {
  if (typeof content === 'string') return content;

  const blocks: AnthropicContentBlock[] = [];
  for (const part of content) {
    if (part.type === 'text') {
      blocks.push({ type: 'text', text: part.text });
      continue;
    }
    const match = DATA_URL_PATTERN.exec(part.image_url.url);
    if (match) {
      blocks.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
    } else {
      blocks.push({ type: 'image', source: { type: 'url', url: part.image_url.url } });
    }
  }
  if (blocks.length === 0) return '';
  return blocks;
};

export interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export interface AnthropicRequestBodyParams {
  model?: string;
  /** Agentic working set — plain ChatMessage-shaped entries are a subset. */
  messages: AgenticMessage[];
  temperature?: number;
  maxTokens?: number;
  stream: boolean;
  tools?: AnthropicTool[];
  /** Extended-thinking control (standard Anthropic Messages API field). Omit
   * to leave the server's own default untouched — only pass this when a
   * caller needs to force it either way. */
  thinking?: { type: 'enabled' | 'disabled'; budget_tokens?: number };
}

export interface AnthropicRequestBody {
  model: string;
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicContentBlock[] }>;
  max_tokens: number;
  temperature: number;
  stream: boolean;
  tools?: AnthropicTool[];
  thinking?: { type: 'enabled' | 'disabled'; budget_tokens?: number };
}

/** Lenient JSON parse of a tool-call `arguments` string → object (or `{}`). */
export const parseToolArguments = (raw: string): Record<string, unknown> => {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

/** Convert OpenAI-shaped `tools` into the Anthropic `tools` array. */
export const toAnthropicTools = (tools: LlmTool[]): AnthropicTool[] =>
  tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters ?? { type: 'object', properties: {} },
  }));

/** A system message's (string) content; a parts content joins its text parts. */
const systemMessageText = (content: string | ChatContentPart[]): string => {
  if (typeof content === 'string') return content;
  return content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
};

/**
 * Build the Anthropic `/messages` request body. Every `role: 'system'`
 * message is hoisted into the top-level `system` field (Anthropic rejects a
 * system role inside `messages`); the remaining messages are mapped to
 * `user`/`assistant` with converted content. `max_tokens` is REQUIRED by the
 * Anthropic API — always send it (default 4096).
 */
export const buildAnthropicRequestBody = (params: AnthropicRequestBodyParams): AnthropicRequestBody => {
  const { messages, temperature, maxTokens, stream, tools } = params;

  const systemParts: string[] = [];
  const mapped: AnthropicRequestBody['messages'] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      const text = systemMessageText(message.content ?? '');
      if (text) systemParts.push(text);
      continue;
    }
    // Tool results ride on `user` messages with `tool_result` blocks.
    if (message.role === 'tool') {
      const resultContent = typeof message.content === 'string' ? message.content : '';
      mapped.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: message.tool_call_id ?? '', content: resultContent }],
      });
      continue;
    }
    // Assistant messages that requested tools carry `tool_use` blocks.
    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      const blocks: AnthropicContentBlock[] = [];
      const textContent = toAnthropicContent(message.content ?? '');
      if (typeof textContent === 'string') {
        if (textContent) blocks.push({ type: 'text', text: textContent });
      } else {
        blocks.push(...textContent);
      }
      for (const tc of message.tool_calls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseToolArguments(tc.function.arguments) });
      }
      mapped.push({ role: 'assistant', content: blocks });
      continue;
    }
    mapped.push({ role: message.role, content: toAnthropicContent(message.content ?? '') });
  }

  return {
    model: params.model || DEFAULT_MODEL,
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    messages: mapped,
    max_tokens: maxTokens ?? 4096,
    temperature: temperature ?? 0.7,
    stream,
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(params.thinking ? { thinking: params.thinking } : {}),
  };
};

/**
 * Parse one Anthropic SSE `data:` payload. Returns the relevant fields, or
 * `null` for non-JSON input / unhandled event types (e.g. `error`, non-tool
 * `content_block_start`) — the caller simply skips those.
 */
export const parseAnthropicSSEData = (data: string): AnthropicSSEParse | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const event = parsed as {
    type?: string;
    index?: number;
    message?: { model?: string };
    content_block?: { type?: string; id?: string; name?: string };
    delta?: { type?: string; text?: string; thinking?: string; partial_json?: string; stop_reason?: string };
  };

  switch (event.type) {
    case 'message_start': {
      const model = event.message?.model;
      return typeof model === 'string' && model ? { model } : {};
    }
    case 'content_block_start': {
      const block = event.content_block;
      // Only `tool_use` blocks matter here — text/thinking blocks are
      // announced implicitly by their deltas.
      if (
        block?.type === 'tool_use' &&
        typeof block.id === 'string' &&
        typeof block.name === 'string'
      ) {
        return { toolUseStart: { index: event.index ?? -1, id: block.id, name: block.name } };
      }
      return null;
    }
    case 'content_block_delta': {
      const delta = event.delta;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') return { textDelta: delta.text };
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        return { thinkingDelta: delta.thinking };
      }
      if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        return { toolUseArgsDelta: { index: event.index ?? -1, partialJson: delta.partial_json } };
      }
      return null; // unknown delta type — not handled
    }
    case 'content_block_stop':
      return { contentBlockStop: { index: event.index ?? -1 } };
    case 'message_delta': {
      const stopReason = event.delta?.stop_reason;
      return typeof stopReason === 'string' ? { stopReason } : {};
    }
    case 'message_stop':
      return { stop: true };
    default:
      return null;
  }
};

/** Extract `content[0].text` from a non-streaming Anthropic response body. */
export const parseAnthropicTitleText = (json: unknown): string => {
  if (typeof json !== 'object' || json === null) return '';
  const content = (json as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const first = content[0];
  if (typeof first !== 'object' || first === null) return '';
  const text = (first as { text?: unknown }).text;
  return typeof text === 'string' ? text : '';
};

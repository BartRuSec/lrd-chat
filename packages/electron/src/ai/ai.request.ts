import {
  wrapLanguageModel,
  extractReasoningMiddleware,
  type LanguageModel,
  type ModelMessage,
  type UserContent,
} from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { ChatMessage, ChatContentPart, ApiType } from '../types.js';
import { DEFAULT_API_ENDPOINT, computeReasoningBudget } from '@lrd-chat/shared/constants';
import type { ReasoningProviderOptions } from './ai.types.js';
import { NoModelSelectedError } from './ai.stream.error.js';

/**
 * Private, genuinely separate concern from `ai.ts`'s turn-execution state
 * machine: request-building — converting this app's plain message/config
 * shapes into what the `ai` SDK expects. Only `ai.ts` (and `ai.completion.ts`,
 * for the one-shot generation path) imports this.
 */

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
  if (!model) throw new NoModelSelectedError();
  const modelId = model;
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

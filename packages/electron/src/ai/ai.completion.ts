import { generateText } from 'ai';
import type { ChatMessage, ApiType } from '../types.js';
import { DEFAULT_API_TYPE } from '@lrd-chat/shared/constants';
import { toModelMessages, buildLanguageModel, buildReasoningProviderOptions } from './ai.request.js';

/**
 * Private, genuinely separate concern from `ai.ts`'s streaming turn: a
 * generic one-shot "ask the model, get text back" call (`generateText`, not
 * `streamText` — a different code path, no multi-step tool loop, no
 * `StreamEvent`s). No domain knowledge of what the text is FOR — a title, a
 * summary, anything a future caller needs — lives here; that's the caller's
 * job (see `sessions/sessions.titling.ts`).
 */
export const generateCompletion = async (params: {
  messages: ChatMessage[];
  apiEndpoint: string;
  model: string;
  apiKey?: string;
  apiType?: ApiType;
  temperature?: number;
  maxTokens?: number;
  /** `undefined` sends no explicit override — same default-off behavior as the live chat stream. */
  reasoningEnabled?: boolean;
}): Promise<string> => {
  const type: ApiType = params.apiType || DEFAULT_API_TYPE;
  const maxOutputTokens = params.maxTokens ?? 4096;
  const result = await generateText({
    model: buildLanguageModel(type, params.apiEndpoint, params.apiKey, params.model),
    messages: toModelMessages(params.messages),
    allowSystemInMessages: true,
    temperature: params.temperature ?? 0.7,
    maxOutputTokens,
    providerOptions: buildReasoningProviderOptions(type, params.reasoningEnabled, maxOutputTokens),
  });
  return result.text;
};

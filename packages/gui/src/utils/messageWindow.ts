import type { ChatMessage } from '../types';
import { IMAGE_TOKEN_ESTIMATE } from './contentParts';

export const DEFAULT_CONTEXT_TOKENS = 8192;
export const MIN_INPUT_BUDGET = 1024;

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export const estimateContentTokens = (content: ChatMessage['content']): number => {
  if (typeof content === 'string') return estimateTokens(content);
  return content.reduce(
    (sum, part) => sum + (part.type === 'text' ? estimateTokens(part.text) : IMAGE_TOKEN_ESTIMATE),
    0,
  );
};

export const estimateMessageTokens = (msg: ChatMessage): number =>
  estimateContentTokens(msg.content) + 4;

export const computeInputBudget = (
  ctx: number,
  maxOutput: number,
): number => {
  const budget = ctx - Math.min(maxOutput, ctx / 2);
  return Math.max(budget, Math.min(MIN_INPUT_BUDGET, ctx));
};

export interface BuildWindowResult {
  window: ChatMessage[];
  totalTokens: number;
  trimmedCount: number;
}

export const buildContextWindow = (
  systemPrompt: string | undefined,
  history: ChatMessage[],
  maxContextTokens: number | undefined,
  maxOutputTokens: number,
): BuildWindowResult => {
  const ctx = maxContextTokens ?? DEFAULT_CONTEXT_TOKENS;
  const budget = computeInputBudget(ctx, maxOutputTokens);

  const system: ChatMessage | null =
    systemPrompt && systemPrompt.trim() !== ''
      ? { role: 'system', content: systemPrompt }
      : null;

  const systemTokens = system ? estimateMessageTokens(system) : 0;
  const availableForMessages = budget - systemTokens;

  const window: ChatMessage[] = [];
  let used = 0;
  let trimmedCount = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const cost = estimateMessageTokens(msg);

    if (used + cost > availableForMessages) {
      // Skip this message and all older ones (the loop goes newest→oldest,
      // so `i` is now the oldest included; break keeps everything newer).
      trimmedCount = i + 1;
      break;
    }

    used += cost;
    window.unshift(msg);
  }

  if (system) {
    window.unshift(system);
  }

  return { window, totalTokens: used + systemTokens, trimmedCount };
};

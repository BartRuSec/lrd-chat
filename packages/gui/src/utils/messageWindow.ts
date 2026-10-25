import { ATTACHMENT_MAX_INLINE_IMAGES } from '@lrd-chat/shared/constants';
import type { ChatContentPart, ChatMessage } from '../types';
import { IMAGE_TOKEN_ESTIMATE, truncateForModel } from './contentParts';

export const DEFAULT_CONTEXT_TOKENS = 8192;
/** Head-room for the `…[truncated N of M chars]` marker appended past the cap. */
const MARKER_RESERVE_CHARS = 128;
export const MIN_INPUT_BUDGET = 1024;
/** Slack for the chars/4 token estimate being off and for request framing. */
export const SAFETY_BUFFER_TOKENS = 512;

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
  const budget = ctx - Math.min(maxOutput, ctx / 2) - SAFETY_BUFFER_TOKENS;
  return Math.max(budget, Math.min(MIN_INPUT_BUDGET, ctx));
};

/**
 * Shrinks one message to fit `budget` tokens **without ever emptying it**.
 *
 * Used for the newest turn, which must reach the model even when it is too
 * big on its own: dropping it made the model answer as if the user had asked
 * nothing at all. Images are capped as well as text — at a flat
 * IMAGE_TOKEN_ESTIMATE apiece, a handful of them can exhaust the budget with
 * no text to truncate.
 */
export const fitMessageToBudget = (msg: ChatMessage, budget: number): ChatMessage => {
  const usable = Math.max(budget - 4, 1);
  // The truncation marker is appended *after* the cap, so reserve room for it
  // or the fitted message ends up over budget by exactly the marker.
  const charBudget = (tokens: number): number => Math.max(tokens * 4 - MARKER_RESERVE_CHARS, 1);

  if (typeof msg.content === 'string') {
    if (estimateMessageTokens(msg) <= budget) return msg;
    return { ...msg, content: truncateForModel(msg.content, charBudget(usable)) };
  }

  if (estimateMessageTokens(msg) <= budget) return msg;

  const maxImages = Math.max(
    1,
    Math.min(ATTACHMENT_MAX_INLINE_IMAGES, Math.floor(usable / IMAGE_TOKEN_ESTIMATE / 2)),
  );

  const kept: ChatContentPart[] = [];
  let images = 0;
  let omitted = 0;
  for (const part of msg.content) {
    if (part.type === 'image_url') {
      if (images < maxImages) {
        kept.push(part);
        images += 1;
      } else {
        omitted += 1;
      }
    } else {
      kept.push(part);
    }
  }
  if (omitted > 0) {
    kept.push({
      type: 'text',
      text: `[${omitted} image(s) omitted — context budget exceeded]`,
    });
  }

  const imageCost = images * IMAGE_TOKEN_ESTIMATE;
  const textBudget = usable - imageCost;

  if (textBudget <= 0) {
    // Even the images alone blow the budget; keep one and a marker so the
    // turn still says something rather than vanishing.
    const firstText = kept.find((p) => p.type === 'text');
    return {
      ...msg,
      content: [
        {
          type: 'text',
          text: truncateForModel(firstText?.type === 'text' ? firstText.text : '', charBudget(usable)),
        },
        { type: 'text', text: '[Attachments omitted — context budget exceeded]' },
      ],
    };
  }

  const textIndexes = kept.reduce<number[]>((acc, part, i) => {
    if (part.type === 'text') acc.push(i);
    return acc;
  }, []);
  const totalTextChars = textIndexes.reduce((sum, i) => {
    const part = kept[i];
    return sum + (part.type === 'text' ? part.text.length : 0);
  }, 0);
  // One marker allowance per part that may be truncated, not one overall.
  const allowedChars = Math.max(
    usable * 4 - imageCost * 4 - MARKER_RESERVE_CHARS * Math.max(textIndexes.length, 1),
    1,
  );

  if (totalTextChars > allowedChars) {
    // Max-min fair allocation: hand out the budget shortest-part-first, so a
    // short label keeps all of its characters and only the oversized parts
    // are cut. A purely proportional share would give an 8-char label a
    // 1-char quota and then append a 30-char marker to it — longer than the
    // original, and unreadable.
    const byLength = [...textIndexes].sort((a, b) => {
      const left = kept[a];
      const right = kept[b];
      const la = left.type === 'text' ? left.text.length : 0;
      const lb = right.type === 'text' ? right.text.length : 0;
      return la - lb;
    });
    let remaining = allowedChars;
    let pending = byLength.length;
    for (const i of byLength) {
      const part = kept[i];
      if (part.type !== 'text') continue;
      const share = Math.max(Math.floor(remaining / pending), 1);
      if (part.text.length <= share) {
        remaining -= part.text.length;
      } else {
        kept[i] = { ...part, text: truncateForModel(part.text, share) };
        remaining -= share;
      }
      pending -= 1;
    }
  }

  return { ...msg, content: kept };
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
      if (window.length === 0) {
        // Nothing admitted yet, so this *is* the newest message. Dropping it
        // would leave a system-only request and the model would answer as if
        // the user had asked nothing; shrink it to fit instead.
        const fitted = fitMessageToBudget(msg, availableForMessages);
        window.unshift(fitted);
        used = estimateMessageTokens(fitted);
        trimmedCount = i;
        break;
      }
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

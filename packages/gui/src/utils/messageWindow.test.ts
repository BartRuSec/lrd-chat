import { describe, it, expect } from 'vitest';
import { ATTACHMENT_MAX_INLINE_IMAGES } from '@lrd-chat/shared/constants';
import {
  estimateTokens,
  estimateContentTokens,
  estimateMessageTokens,
  computeInputBudget,
  buildContextWindow,
  fitMessageToBudget,
  DEFAULT_CONTEXT_TOKENS,
  MIN_INPUT_BUDGET,
  SAFETY_BUFFER_TOKENS,
} from './messageWindow';
import { IMAGE_TOKEN_ESTIMATE } from './contentParts';
import type { ChatMessage } from '../types';

const imagePart = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AA' } };

describe('estimateTokens', () => {
  it('returns ceil(chars/4)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a')).toBe(1);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('x'.repeat(1000))).toBe(250);
  });
});

describe('estimateMessageTokens', () => {
  it('returns estimateTokens(content) + 4', () => {
    expect(estimateMessageTokens({ role: 'user', content: '' })).toBe(4);
    expect(estimateMessageTokens({ role: 'assistant', content: 'hello' })).toBe(6);
  });

  it('estimates array content as the sum of parts + 4', () => {
    expect(
      estimateMessageTokens({ role: 'user', content: [{ type: 'text', text: 'abcd' }, imagePart] }),
    ).toBe(estimateTokens('abcd') + IMAGE_TOKEN_ESTIMATE + 4);
  });
});

describe('estimateContentTokens', () => {
  it('treats a plain string as before', () => {
    expect(estimateContentTokens('abcd')).toBe(1);
    expect(estimateContentTokens('')).toBe(0);
  });

  it('sums text parts with ceil(len/4)', () => {
    expect(estimateContentTokens([{ type: 'text', text: 'abcd' }, { type: 'text', text: 'abcde' }])).toBe(3);
  });

  it('uses IMAGE_TOKEN_ESTIMATE per image part', () => {
    expect(estimateContentTokens([imagePart])).toBe(IMAGE_TOKEN_ESTIMATE);
    expect(estimateContentTokens([imagePart, imagePart])).toBe(IMAGE_TOKEN_ESTIMATE * 2);
  });
});

describe('computeInputBudget', () => {
  it('subtracts min(maxOutput, ctx/2) and the safety buffer from ctx', () => {
    expect(computeInputBudget(8192, 4096)).toBe(4096 - SAFETY_BUFFER_TOKENS);
    expect(computeInputBudget(8192, 2048)).toBe(6144 - SAFETY_BUFFER_TOKENS);
  });
  it('floors at min(MIN_INPUT_BUDGET, ctx)', () => {
    expect(computeInputBudget(1000, 99999)).toBe(Math.max(1000 - Math.min(99999, 500), Math.min(1024, 1000)));
    // ctx=1000, maxOutput=99999 → min(99999,500)=500 → budget=500, floor=min(1024,1000)=1000
    expect(computeInputBudget(1000, 99999)).toBe(1000);
  });
});

describe('buildContextWindow', () => {
  it('returns empty window for empty history and no system prompt', () => {
    const { window, totalTokens, trimmedCount } = buildContextWindow(undefined, [], undefined, 4096);
    expect(window).toEqual([]);
    expect(totalTokens).toBe(0);
    expect(trimmedCount).toBe(0);
  });

  it('includes system prompt at index 0 when provided', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'hi' }];
    const { window } = buildContextWindow('You are helpful.', history, undefined, 4096);
    expect(window[0]).toEqual({ role: 'system', content: 'You are helpful.' });
    expect(window[1]).toEqual({ role: 'user', content: 'hi' });
  });

  it('does not include system prompt when empty string', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'hi' }];
    const { window } = buildContextWindow('', history, undefined, 4096);
    expect(window[0]).toEqual({ role: 'user', content: 'hi' });
    expect(window.length).toBe(1);
  });

  it('does not include system prompt when whitespace-only', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'hi' }];
    const { window } = buildContextWindow('   ', history, undefined, 4096);
    expect(window[0]).toEqual({ role: 'user', content: 'hi' });
    expect(window.length).toBe(1);
  });

  it('keeps all messages when within budget', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ];
    const { window, trimmedCount } = buildContextWindow(undefined, history, undefined, 4096);
    expect(window.length).toBe(3);
    expect(trimmedCount).toBe(0);
  });

  it('trims oldest messages when over budget', () => {
    const longMsg = 'x'.repeat(4000); // 1000 tokens + 4 = 1004
    const history: ChatMessage[] = [
      { role: 'user', content: longMsg },        // oldest
      { role: 'assistant', content: longMsg },
      { role: 'user', content: 'new' },          // newest
    ];
    // ctx=9000, maxOutput=4096 → budget=9000-4096-512=4392
    const { window, trimmedCount } = buildContextWindow(undefined, history, 9000, 4096);
    // 'new' = 2+4=6 tokens, longMsg = 1004 tokens
    // From newest: 'new'(6) + longMsg(1004) = 1010 ≤ 4096 → include
    // Next longMsg: 1010+1004=2014 ≤ 4392 → include
    // All 3 fit
    expect(window.length).toBe(3);
    expect(trimmedCount).toBe(0);
  });

  it('trims when budget is very small', () => {
    const longMsg = 'x'.repeat(16000); // 4000 tokens + 4 = 4004
    const history: ChatMessage[] = [
      { role: 'user', content: longMsg },
      { role: 'assistant', content: longMsg },
      { role: 'user', content: 'hi' },
    ];
    // ctx=9000, maxOutput=4096 → budget=9000-4096-512=4392
    const { window, trimmedCount } = buildContextWindow(undefined, history, 9000, 4096);
    // 'hi' = 1+4=5, longMsg = 4004
    // From newest: 'hi'(5) + longMsg(4004) = 4009 > 4392? No, 4009 ≤ 4392
    // Actually let me recalculate: 'hi' = ceil(2/4)=1, +4 = 5
    // longMsg = ceil(16000/4)=4000, +4 = 4004
    // 5 + 4004 = 4009 ≤ 4392 → include both
    // Next longMsg: 4009 + 4004 = 8013 > 4392 → trim
    expect(window.length).toBe(2);
    expect(trimmedCount).toBe(1);
  });

  it('always keeps the newest message even if it alone exceeds budget', () => {
    // The spec says "newest always kept" — but the loop logic breaks on the
    // first message that doesn't fit. Let me verify: the loop goes from
    // newest to oldest. The NEWEST message is never dropped outright: losing
    // it made the model answer as if the user had asked nothing at all, so an
    // over-budget newest turn is shrunk to fit instead.
    const hugeMsg = 'x'.repeat(20000); // 5000+4 = 5004 > budget 4096
    const history: ChatMessage[] = [{ role: 'user', content: hugeMsg }];
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    expect(window.length).toBe(1);
    expect(String(window[0].content)).toContain('truncated');
    expect(estimateMessageTokens(window[0])).toBeLessThanOrEqual(4096);
    expect(trimmedCount).toBe(0);
  });

  it('uses DEFAULT_CONTEXT_TOKENS when maxContextTokens is undefined', () => {
    const history: ChatMessage[] = [{ role: 'user', content: 'test' }];
    const { window } = buildContextWindow(undefined, history, undefined, 4096);
    expect(window.length).toBe(1);
    // With ctx=8192, maxOutput=4096, budget=4096 — plenty of room
  });

  it('totalTokens includes system prompt tokens', () => {
    const sysPrompt = 'You are a helpful assistant.'; // 28 chars → 7 tokens + 4 = 11
    const history: ChatMessage[] = [{ role: 'user', content: 'hi' }]; // 1+4=5
    const { totalTokens } = buildContextWindow(sysPrompt, history, undefined, 4096);
    expect(totalTokens).toBe(estimateMessageTokens({ role: 'system', content: sysPrompt }) + estimateMessageTokens({ role: 'user', content: 'hi' }));
  });

  it('trims using the flat image estimate for image parts', () => {
    const imageMsg: ChatMessage = { role: 'user', content: [imagePart] }; // 1000 + 4 = 1004
    const history: ChatMessage[] = [
      { role: 'user', content: 'x'.repeat(16000) }, // 4000 + 4 = 4004 (oldest)
      { role: 'assistant', content: 'ok' },        // 1 + 4 = 5
      imageMsg,
    ];
    // budget = 4096. From newest: imageMsg(1004) + 'ok'(5) = 1009 ≤ 4096 → keep both
    // Next: 1009 + 4004 = 5013 > 4096 → trim the oldest
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    expect(window.length).toBe(2);
    expect(trimmedCount).toBe(1);
    expect(window[0]).toEqual({ role: 'assistant', content: 'ok' });
    expect(window[1]).toEqual(imageMsg);
  });

  it('keeps an over-budget image message rather than emptying the window', () => {
    // Even when the flat image estimate alone exceeds the budget, the newest
    // turn survives — at least one image is kept so the turn still says
    // something.
    const imageMsg: ChatMessage = { role: 'user', content: [imagePart] }; // 1000 + 4 = 1004
    // ctx=900, maxOutput=4096 → budget = 900 - min(4096,450) = 450, floor = 900
    const { window } = buildContextWindow(undefined, [imageMsg], 900, 4096);
    expect(window.length).toBe(1);
    expect(Array.isArray(window[0].content)).toBe(true);
  });

  it('trimmedCount counts the messages that were removed', () => {
    const longMsg = 'x'.repeat(32000); // 8000+4 = 8004
    const history: ChatMessage[] = [
      { role: 'user', content: longMsg },
      { role: 'assistant', content: longMsg },
      { role: 'user', content: longMsg },
      { role: 'assistant', content: 'ok' }, // 1+4=5
    ];
    // budget = 4096
    // From newest: 'ok'(5) + longMsg(8004) = 8009 > 4096 → break
    // Only 'ok' is kept
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    expect(window.length).toBe(1);
    expect(trimmedCount).toBe(3);
  });
});

describe('newest-turn survival', () => {
  const bigText = 'x'.repeat(200_000); // ~50k tokens, far over any budget

  it('keeps the newest turn instead of returning a system-only window', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'older' },
      { role: 'assistant', content: 'older reply' },
      { role: 'user', content: bigText },
    ];
    const { window } = buildContextWindow('sys', history, 8192, 4096);
    expect(window.length).toBeGreaterThan(1);
    expect(window[0].role).toBe('system');
    expect(window[window.length - 1].role).toBe('user');
    expect(String(window[window.length - 1].content)).toContain('truncated');
  });

  it('never returns a system-only window for a non-empty history', () => {
    for (const content of [bigText, 'short']) {
      const { window } = buildContextWindow('sys', [{ role: 'user', content }], 8192, 4096);
      expect(window.filter((m) => m.role !== 'system').length).toBeGreaterThan(0);
    }
  });

  it('caps inline images when the turn is nothing but images', () => {
    const img = { type: 'image_url' as const, image_url: { url: 'data:image/png;base64,AAA' } };
    const history: ChatMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'look' }, img, img, img, img, img, img] },
    ];
    const { window } = buildContextWindow(undefined, history, 8192, 4096);
    const parts = window[0].content as Array<{ type: string; text?: string }>;
    const images = parts.filter((p) => p.type === 'image_url');
    expect(images.length).toBeLessThanOrEqual(ATTACHMENT_MAX_INLINE_IMAGES);
    expect(images.length).toBeGreaterThan(0);
    expect(parts.some((p) => p.type === 'text' && p.text?.includes('omitted'))).toBe(true);
  });

  it('does not mutate the message it was given', () => {
    const original: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'q' },
        { type: 'text', text: 'y'.repeat(100_000) },
      ],
    };
    const snapshot = JSON.parse(JSON.stringify(original));
    fitMessageToBudget(original, 1000);
    expect(original).toEqual(snapshot);
  });

  it('is idempotent — fitting twice does not truncate twice', () => {
    const msg: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'q' },
        { type: 'text', text: 'y'.repeat(100_000) },
      ],
    };
    const once = fitMessageToBudget(msg, 1000);
    const twice = fitMessageToBudget(once, 1000);
    expect(twice).toEqual(once);
  });

  it('leaves short parts alone and cuts only what is oversized', () => {
    const shortLabel = '[File: notes.txt — text/plain, 12 B]';
    const msg: ChatMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'question' },
        { type: 'text', text: shortLabel },
        { type: 'text', text: 'z'.repeat(100_000) },
      ],
    };
    const fitted = fitMessageToBudget(msg, 2000);
    const parts = fitted.content as Array<{ type: string; text: string }>;
    // Short parts must survive verbatim: truncating them to a tiny share
    // would make them longer than the original once the marker is appended.
    expect(parts[0].text).toBe('question');
    expect(parts[1].text).toBe(shortLabel);
    expect(parts[2].text).toContain('truncated');
    expect(estimateMessageTokens(fitted)).toBeLessThanOrEqual(2000);
  });

  it('stays within budget with many text parts each carrying a marker', () => {
    const content = Array.from({ length: 6 }, (_, i) => ({
      type: 'text' as const,
      text: `part-${i}-${'w'.repeat(30_000)}`,
    }));
    const fitted = fitMessageToBudget({ role: 'user', content }, 3000);
    expect(estimateMessageTokens(fitted)).toBeLessThanOrEqual(3000);
  });

  it('leaves a message that already fits untouched', () => {
    const msg: ChatMessage = { role: 'user', content: 'tiny' };
    expect(fitMessageToBudget(msg, 4096)).toBe(msg);
  });

  it('reports the older messages it dropped', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: bigText },
    ];
    const { trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    expect(trimmedCount).toBe(2);
  });
});

describe('constants', () => {
  it('exports expected defaults', () => {
    expect(DEFAULT_CONTEXT_TOKENS).toBe(8192);
    expect(MIN_INPUT_BUDGET).toBe(1024);
  });
});

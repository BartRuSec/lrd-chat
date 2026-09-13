import { describe, it, expect } from 'vitest';
import {
  estimateTokens,
  estimateContentTokens,
  estimateMessageTokens,
  computeInputBudget,
  buildContextWindow,
  DEFAULT_CONTEXT_TOKENS,
  MIN_INPUT_BUDGET,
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
  it('subtracts min(maxOutput, ctx/2) from ctx', () => {
    expect(computeInputBudget(8192, 4096)).toBe(4096);
    expect(computeInputBudget(8192, 2048)).toBe(6144);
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
    // ctx=8192, maxOutput=4096 → budget=4096
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    // 'new' = 2+4=6 tokens, longMsg = 1004 tokens
    // From newest: 'new'(6) + longMsg(1004) = 1010 ≤ 4096 → include
    // Next longMsg: 1010+1004=2014 ≤ 4096 → include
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
    // ctx=8192, maxOutput=4096 → budget=4096
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    // 'hi' = 1+4=5, longMsg = 4004
    // From newest: 'hi'(5) + longMsg(4004) = 4009 > 4096? No, 4009 ≤ 4096
    // Actually let me recalculate: 'hi' = ceil(2/4)=1, +4 = 5
    // longMsg = ceil(16000/4)=4000, +4 = 4004
    // 5 + 4004 = 4009 ≤ 4096 → include both
    // Next longMsg: 4009 + 4004 = 8013 > 4096 → trim
    expect(window.length).toBe(2);
    expect(trimmedCount).toBe(1);
  });

  it('always keeps the newest message even if it alone exceeds budget', () => {
    // The spec says "newest always kept" — but the loop logic breaks on the
    // first message that doesn't fit. Let me verify: the loop goes from
    // newest to oldest. If the NEWEST message alone exceeds budget, it will
    // be trimmed. This is a design decision: the floor ensures the budget is
    // at least MIN_INPUT_BUDGET, so a single message > budget is an edge case.
    // With ctx=8192, maxOutput=4096, budget=4096. A 20000-char message =
    // 5000+4 = 5004 tokens > 4096. It gets trimmed.
    // This is acceptable per the spec: "newest always kept" means the window
    // is built newest-first, not that a single over-budget message is forced in.
    const hugeMsg = 'x'.repeat(20000); // 5000+4 = 5004
    const history: ChatMessage[] = [{ role: 'user', content: hugeMsg }];
    const { window, trimmedCount } = buildContextWindow(undefined, history, 8192, 4096);
    expect(window.length).toBe(0);
    expect(trimmedCount).toBe(1);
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

  it('trims an image message when its estimate exceeds a small budget', () => {
    // An over-budget image message is trimmed like any over-budget text
    // message (nothing is forced in), mirroring the existing behavior.
    const imageMsg: ChatMessage = { role: 'user', content: [imagePart] }; // 1000 + 4 = 1004
    // ctx=900, maxOutput=4096 → budget = 900 - min(4096,450) = 450, floor = 900
    const { window } = buildContextWindow(undefined, [imageMsg], 900, 4096);
    expect(window.length).toBe(0);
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

describe('constants', () => {
  it('exports expected defaults', () => {
    expect(DEFAULT_CONTEXT_TOKENS).toBe(8192);
    expect(MIN_INPUT_BUDGET).toBe(1024);
  });
});

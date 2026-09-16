import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT, CANNED_RESPONSE } from './helpers/mock-electron';

/**
 * E2E spec — chat context history moving window.
 *
 * Verifies (via an injected window.electron mock that records stream calls):
 *  1. Full conversation history reaches the model (bug regression).
 *  2. The moving window trims from the oldest when the budget is exceeded.
 *  3. The system message is always first, even under trim.
 *  4. UI states (Generating indicator, assistant bubble, no phantom calls).
 */

const SYSTEM_PROMPT = 'You are a helpful assistant. Respond in the same language as the user.';

test.beforeEach(async ({ page }) => {
  // Seed persisted settings so the store rehydrates with the right model + endpoint.
  await page.addInitScript((sysPrompt) => {
    localStorage.setItem(
      'lrd-chat-settings',
      JSON.stringify({
        state: {
          apiEndpoint: 'http://localhost:8000/v1',
          systemPrompt: sysPrompt,
          temperature: 0.7,
          maxTokens: 4096,
          selectedModel: 'e2e-model',
          modelLoaded: true,
        },
        version: 0,
      }),
    );
  }, SYSTEM_PROMPT);
  await page.addInitScript(MOCK_ELECTRON_SCRIPT);
  await page.addInitScript(() => {
    (window as unknown as { electron: { __models: unknown[] } }).electron.__models = [
      { id: 'e2e-model', name: 'e2e-model', ownedBy: '', maxContextTokens: 260 },
    ];
  });
});

test.describe('Chat history window', () => {
  test('full history is sent on the second turn (bug regression)', async ({ page }) => {
    await page.goto('/');

    // Turn 1
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });
    await input.fill('Hello, this is turn one');
    await input.press('Enter');

    // Wait for assistant bubble (turn 1 response)
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 5000 });

    // Turn 2
    await input.fill('And this is turn two');
    await input.press('Enter');

    // Wait for assistant bubble (turn 2 response)
    await expect(page.getByText('simulated AI response')).toHaveCount(2, { timeout: 5000 });

    // Verify the turn-2 stream call carried the full history
    const turn2Call = await page.evaluate(() => (window as any).electron.__streamCalls[1]);
    expect(turn2Call).toBeDefined();
    const messages = turn2Call.messages as Array<{ role: string; content: string }>;

    // System prompt at index 0
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toBe(SYSTEM_PROMPT);

    // Turn-1 user message present
    const hasTurn1User = messages.some(
      (m) => m.role === 'user' && m.content === 'Hello, this is turn one',
    );
    expect(hasTurn1User).toBe(true);

    // Turn-1 assistant response present
    const hasTurn1Assistant = messages.some(
      (m) => m.role === 'assistant' && m.content === CANNED_RESPONSE,
    );
    expect(hasTurn1Assistant).toBe(true);

    // Turn-2 user message is last
    const lastMsg = messages[messages.length - 1];
    expect(lastMsg.role).toBe('user');
    expect(lastMsg.content).toBe('And this is turn two');

    // Exactly 4 messages: system, u1, a1, u2
    expect(messages).toHaveLength(4);

    // Exactly 2 stream calls (one per user send — no phantom calls)
    const callCount = await page.evaluate(() => (window as any).electron.__streamCalls.length);
    expect(callCount).toBe(2);
  });

  test('moving window trims from the oldest under budget pressure', async ({ page }) => {
    await page.goto('/');

    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    // Send 6 turns of ~200-char messages to exceed the 260-token budget
    for (let i = 1; i <= 6; i++) {
      const content = `Turn ${i}: ` + 'x'.repeat(195);
      await input.fill(content);
      await input.press('Enter');
      await expect(page.getByText('simulated AI response')).toHaveCount(i, { timeout: 5000 });
    }

    // Inspect the last stream call
    const lastCall = await page.evaluate(() => {
      const calls = (window as any).electron.__streamCalls;
      return calls[calls.length - 1];
    });
    const messages = lastCall.messages as Array<{ role: string; content: string }>;

    // System at index 0
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toBe(SYSTEM_PROMPT);

    // Turn-6 user is the last message
    const lastMsg = messages[messages.length - 1];
    expect(lastMsg.role).toBe('user');
    expect(lastMsg.content).toContain('Turn 6');

    // Turn-1 user is absent (trimmed from the oldest)
    const hasTurn1 = messages.some(
      (m) => m.role === 'user' && m.content.startsWith('Turn 1'),
    );
    expect(hasTurn1).toBe(false);

    // Window is smaller than the full history (6 user + 5 assistant = 11 messages + 1 system = 12)
    expect(messages.length).toBeLessThan(12);
  });

  test('UI states: generating indicator visible during stream, no phantom calls', async ({ page }) => {
    await page.goto('/');

    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    // Turn 1
    await input.fill('Generating test');
    await input.press('Enter');

    // "Generating..." indicator should be visible during the stream
    const generatingIndicator = page.getByText(/Generating\.\.\./i);
    await expect(generatingIndicator).toBeVisible({ timeout: 3000 });

    // Wait for the response
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 5000 });

    // After done, the indicator should be gone
    await expect(generatingIndicator).not.toBeVisible();

    // Exactly 1 stream call
    const callCount = await page.evaluate(() => (window as any).electron.__streamCalls.length);
    expect(callCount).toBe(1);
  });
});

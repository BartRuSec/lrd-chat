import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * Structural check for the grouped tool-call chip layout (ToolCallList):
 * one chip per MCP server, side by side, green as long as any call to it
 * succeeded; expanding it reveals its calls as a flat, chronological list
 * (never re-grouped/reordered by tool name). The answer text always starts
 * its own line below the chip area.
 *
 * Seeds a persisted assistant message with toolCalls directly via the chat
 * store (`_lrdChatStore.setState`) rather than driving a live MCP server —
 * this is a rendering test, not a protocol test.
 */
test.describe('Tool-call chip grouping (mock profile)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(MOCK_ELECTRON_SCRIPT);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
  });

  async function seedAssistantMessage(page: import('@playwright/test').Page, toolCalls: Array<Record<string, unknown>>, content: string, id: string) {
    await page.evaluate(
      ({ toolCalls, content, id }) => {
        const store = (
          window as unknown as {
            _lrdChatStore: {
              getState: () => { messages: Array<Record<string, unknown>> };
              setState: (s: Record<string, unknown>) => void;
            };
          }
        )._lrdChatStore;
        const existing = store.getState().messages;
        store.setState({
          messages: [
            ...existing,
            {
              id,
              sessionId: existing[0]?.sessionId ?? 'unknown',
              role: 'assistant',
              content,
              createdAt: Date.now(),
              toolCalls,
            },
          ],
        });
      },
      { toolCalls, content, id },
    );
  }

  test('two servers render side by side; expanding one reveals its calls without disturbing the other', async ({ page }) => {
    await seedAssistantMessage(
      page,
      [
        { callId: 'c1', toolName: 'echo', serverName: 'Alpha Server', status: 'done', result: 'alpha result' },
        { callId: 'c2', toolName: 'greet', serverName: 'Alpha Server', status: 'done', result: 'hi there' },
        { callId: 'c3', toolName: 'search', serverName: 'Beta Server', status: 'error', error: 'timed out' },
      ],
      'Here is what I found.',
      'm-assistant-1',
    );

    const alphaChip = page.getByTestId('server-tool-chip-Alpha Server');
    const betaChip = page.getByTestId('server-tool-chip-Beta Server');
    await expect(alphaChip).toBeVisible();
    await expect(betaChip).toBeVisible();
    await expect(alphaChip).toContainText('Alpha Server · 2');
    // Beta had its only call fail → red.
    await expect(betaChip).toHaveClass(/MuiChip-colorError/);

    // Side by side: same row → roughly equal Y, Beta strictly to the right of Alpha.
    const alphaBox = await alphaChip.boundingBox();
    const betaBox = await betaChip.boundingBox();
    expect(alphaBox).not.toBeNull();
    expect(betaBox).not.toBeNull();
    if (alphaBox && betaBox) {
      expect(Math.abs(alphaBox.y - betaBox.y)).toBeLessThan(4);
      expect(betaBox.x).toBeGreaterThan(alphaBox.x);
    }

    // Expand Alpha — reveals its 2 calls as a flat list. Beta stays collapsed.
    await alphaChip.click();
    await expect(page.getByTestId('tool-call-c1')).toBeVisible();
    await expect(page.getByTestId('tool-call-c2')).toBeVisible();
    await expect(page.getByTestId('tool-call-c3')).not.toBeVisible();
    await expect(betaChip).toBeVisible();

    // The answer text is present and visually below the whole tool area.
    const answer = page.getByText('Here is what I found.');
    await expect(answer).toBeVisible();
    const answerBox = await answer.boundingBox();
    const alphaBoxAfter = await alphaChip.boundingBox();
    if (answerBox && alphaBoxAfter) {
      expect(answerBox.y).toBeGreaterThan(alphaBoxAfter.y);
    }
  });

  test('a server called more than once with the same tool shows a flat, chronological call list — not grouped by tool name', async ({ page }) => {
    await seedAssistantMessage(
      page,
      [
        { callId: 'c1', toolName: 'search', serverName: 'Echo', status: 'done', result: 'a' },
        { callId: 'c2', toolName: 'fetch', serverName: 'Echo', status: 'done', result: 'b' },
        { callId: 'c3', toolName: 'search', serverName: 'Echo', status: 'error', error: 'nope' },
      ],
      'Done.',
      'm-assistant-2',
    );

    const serverChip = page.getByTestId('server-tool-chip-Echo');
    await expect(serverChip).toContainText('Echo · 3');
    // 2 succeeded, 1 failed → green with the failure called out, not red.
    await expect(serverChip).toHaveClass(/MuiChip-colorSuccess/);
    await expect(serverChip).toContainText('(1 failed)');

    await serverChip.click();

    // No intermediate "tool name" chips — a flat call list, in call order.
    await expect(page.getByTestId(/tool-name-chip-/)).toHaveCount(0);
    const c1 = page.getByTestId('tool-call-c1');
    const c2 = page.getByTestId('tool-call-c2');
    const c3 = page.getByTestId('tool-call-c3');
    await expect(c1).toContainText('search');
    await expect(c2).toContainText('fetch');
    await expect(c3).toContainText('search');

    // Order on screen matches call order (search, fetch, search) — never
    // grouped as search(2) above fetch(1).
    const c1Box = await c1.boundingBox();
    const c2Box = await c2.boundingBox();
    const c3Box = await c3.boundingBox();
    if (c1Box && c2Box && c3Box) {
      expect(c1Box.y).toBeLessThan(c2Box.y);
      expect(c2Box.y).toBeLessThan(c3Box.y);
    }
  });
});

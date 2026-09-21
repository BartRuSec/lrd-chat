import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const COMPOSER = 'Type a message...';
const SEARCH = 'Search chats';

/**
 * Chat content search — full renderer flow against the shared deterministic
 * window.electron mock (no Electron, no backend, no SQLite). The mock's
 * `searchSessions` implements the real contract (case-insensitive substring
 * over user/assistant message content, system excluded, `matchCount` + first
 * match `snippet`), so every scenario validates the same semantics the main
 * process FTS query serves.
 *
 * Title note: the mock `generateTitle` renames a session to
 * `'AI: ' + userMessage.slice(0, 24)` — so a content-only phrase must start
 * AFTER character 24 of the user message, and a name+content union phrase
 * must start WITHIN the first 24 characters.
 */
test.describe('Chat content search (mock)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await sleep(1000);
  });

  test('content match: a session is found by message content its name does not contain', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: COMPOSER });
    // 'quantum entanglement' starts at ~char 39 — outside the 24-char title window.
    await textarea.fill('Please summarize the following topic: quantum entanglement basics');
    await textarea.press('Enter');

    await expect(page.getByText('quantum entanglement basics').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    // Let the fire-and-forget title generation settle: 'AI: Please summarize the fol'.
    await sleep(1000);

    await page.getByLabel(SEARCH).fill('quantum entanglement');

    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'AI: Please summarize the fol' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
    // The snippet caption (plain text — no HTML) renders inside the row; the
    // title itself does not contain the phrase, so this proves the caption.
    await expect(row).toContainText('quantum entanglement', { timeout: 5000 });
  });

  test('name match: the synchronous name filter still finds sessions by name', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    await addBtn.click();
    await page.waitForTimeout(300);
    await addBtn.click();
    await page.waitForTimeout(300);
    await expect(page.getByText('New Chat #1')).toBeVisible();
    await expect(page.getByText('New Chat #2')).toBeVisible();

    await page.getByLabel(SEARCH).fill('chat #1');

    // The name filter is synchronous — the row is visible immediately.
    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat #1' }).first();
    await expect(row).toBeVisible({ timeout: 1000 });
    await expect(page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat #2' })).toHaveCount(0);
  });

  test('union: a session matching both name and content renders exactly once', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: COMPOSER });
    // 'zebra' starts at char 10 — inside the 24-char title window → the
    // renamed name ALSO contains it (name + content double match).
    await textarea.fill('notes on zebra facts, zebra again');
    await textarea.press('Enter');

    await expect(page.getByText('notes on zebra facts, zebra again').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    // Title: 'AI: notes on zebra facts, ze' — contains 'zebra'.
    await sleep(1000);

    await page.getByLabel(SEARCH).fill('zebra');

    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'AI: notes on zebra facts, ze' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
    // Name AND content both match — the row must render exactly once.
    await expect(page.locator('li.MuiListItem-root')).toHaveCount(1);
  });

  test('case-insensitive: an uppercase query finds content with different casing', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: COMPOSER });
    // 'Capybara' starts at char 33 — outside the 24-char title window, so the
    // name cannot match; only the (case-insensitive) content search can.
    await textarea.fill('Please tell me in detail about Capybara facts');
    await textarea.press('Enter');

    await expect(page.getByText('Capybara facts').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    // Title: 'AI: Please tell me in detail' — no 'Capybara'.
    await sleep(1000);

    await page.getByLabel(SEARCH).fill('CAPYBARA');

    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'AI: Please tell me in detail' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
  });

  test('system messages are excluded from content search (contract on the mock)', async ({ page }) => {
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);

    // A system marker lands in the only session.
    const sysMsg = await page.evaluate(() => {
      const electron = (window as any).electron;
      const session = electron._sessions[electron._sessions.length - 1];
      return electron.addMessage({ id: 'e2e-system-1', sessionId: session.id, role: 'system', content: 'zzz-system-only-phrase' });
    });
    expect(sysMsg.role).toBe('system');

    // Direct contract assertion: a phrase that exists ONLY in a system row
    // must produce no hits (mirrors the main process: system rows are never indexed).
    const hits = await page.evaluate(async () => {
      const electron = (window as any).electron;
      return electron.searchSessions('zzz-system-only-phrase');
    });
    expect(hits).toEqual([]);
  });

  test('assistant role: a word from the canned response finds the session', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: COMPOSER });
    await textarea.fill('Assistant role probe message');
    await textarea.press('Enter');

    await expect(page.getByText('Assistant role probe message').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    // Title: 'AI: Assistant role probe mes' — no 'deterministic'.
    await sleep(1000);

    // 'deterministic' only exists in the assistant (canned) response.
    await page.getByLabel(SEARCH).fill('deterministic');

    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'AI: Assistant role probe mes' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
  });

  test('no match: the search empty state is shown', async ({ page }) => {
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    await expect(page.getByText('New Chat #1')).toBeVisible();

    await page.getByLabel(SEARCH).fill('zzz-no-such-phrase');

    await expect(page.getByText('No chats found')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Try a different search')).toBeVisible();
  });

  test('clearing the field restores the full list', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    await addBtn.click();
    await page.waitForTimeout(300);
    await addBtn.click();
    await page.waitForTimeout(300);

    const search = page.getByLabel(SEARCH);
    await search.fill('zzz-no-such-phrase');
    await expect(page.getByText('No chats found')).toBeVisible({ timeout: 5000 });

    await search.fill('');

    await expect(page.getByText('New Chat #1')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('New Chat #2')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('No chats found')).toHaveCount(0);
  });

  test('a deleted session drops out of the content results', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: COMPOSER });
    await textarea.fill('Please summarize the following topic: quantum entanglement basics');
    await textarea.press('Enter');

    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    await sleep(1000);

    await page.getByLabel(SEARCH).fill('quantum entanglement');

    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'AI: Please summarize the fol' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });

    // Delete the matched session through its row menu (the search stays applied).
    await row.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();

    // The only matching session is gone — the search shows the empty state.
    await expect(page.getByText('No chats found')).toBeVisible({ timeout: 5000 });
  });
});

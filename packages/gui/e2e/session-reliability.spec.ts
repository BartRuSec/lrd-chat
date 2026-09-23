import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/** Helper: switch session via the Zustand store hook. */
async function switchSessionViaStore(page: import('@playwright/test').Page, sessionId: string) {
  await page.evaluate((id: string) => {
    (window as unknown as { _lrdChatSessionStore: { getState: () => { switchSession: (id: string) => void } } })._lrdChatSessionStore
      .getState().switchSession(id);
  }, sessionId);
}

/** Helper: get a session's id from the store by name. */
async function getSessionIdByName(page: import('@playwright/test').Page, name: string): Promise<string | null> {
  return page.evaluate((n: string) => {
    const sessions = (window as unknown as { _lrdChatSessionStore: { getState: () => { sessions: { id: string; name: string }[] } } })._lrdChatSessionStore.getState().sessions;
    const found = sessions.find((s) => s.name === n);
    return found ? found.id : null;
  }, name);
}

test.describe('Session Reliability', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  // ── Existing tests (updated mock) ────────────────────────────────────────

  test('delete active session → chat window shows "Start a conversation"', async ({ page }) => {
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);

    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');

    // Delete via sidebar
    const sessionItem = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await expect(sessionItem).toBeVisible({ timeout: 5000 });
    await sessionItem.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Single delete is direct — the confirm dialog only remains for batch deletes.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(500);

    content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Start a conversation');
    expect(content).toContain('Send a message to begin');
  });

  test('delete session, create new session → no old messages appear', async ({ page }) => {
    // Create
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);

    // Delete
    const sessionItem = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await sessionItem.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Single delete is direct — the confirm dialog only remains for batch deletes.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(500);

    // Create new
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);

    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');
    expect(content).toContain('Start a conversation');
  });

  test('click "+" when no sessions exist → session is created and visible', async ({ page }) => {
    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('No chats yet');

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);

    content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');
    expect(content).not.toContain('No chats yet');
    expect(content).toContain('Start a conversation');
  });

  // ── NEW: delete active generating session ────────────────────────────────

  test('delete active generating session → no orphan stream events, chat shows empty state', async ({ page }) => {
    // Create session
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);

    // Send a message (starts streaming)
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Delete during generation');
    await textarea.press('Enter');
    await expect(page.getByText('Delete during generation').first()).toBeVisible({ timeout: 5000 });

    // Wait for streaming to start
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Delete the session while it's generating
    const sessionItem = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await sessionItem.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Single delete is direct — the confirm dialog only remains for batch deletes.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(500);

    // Verify: empty state, no errors, no orphan "Generating" indicator
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Start a conversation');
    expect(content).not.toContain('Generating...');
    expect(content).not.toContain('Thinking...');

    // Wait extra to catch any late orphan events
    await page.waitForTimeout(1000);
    const contentAfter = await page.evaluate(() => document.body.innerText);
    expect(contentAfter).not.toContain('simulated AI response');
  });

  // ── NEW: delete background generating session ────────────────────────────

  test('delete background generating session → no orphan events, active session unaffected', async ({ page }) => {
    // Create session A
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send in A (starts streaming)
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Background delete test');
    await textarea.press('Enter');
    await expect(page.getByText('Background delete test').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Create session B, switch to it (A becomes background)
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Delete session A (background, still generating)
    const sessionA = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat #1' }).first();
    await sessionA.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Single delete is direct — the confirm dialog only remains for batch deletes.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(500);

    // Verify: B is still visible and active, no errors
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat #2');
    expect(content).not.toContain('New Chat #1');
    expect(content).not.toContain('Generating...');

    // Wait extra for orphan events
    await page.waitForTimeout(1000);
    const contentAfter = await page.evaluate(() => document.body.innerText);
    expect(contentAfter).not.toContain('Background delete test');
  });

  // ── Background completion is surfaced via the sidebar's green dot ────────
  // (a separate "Response ready" toast used to duplicate this signal; it was
  // removed — a single background-slot toast could silently lose a
  // notification when two sessions finished close together, and the dot is
  // already the correct, per-session source of truth.)

  test('response appears in correct session after switching during generation (sidebar dot)', async ({ page }) => {
    // Create session A
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send in A
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Session A message');
    await textarea.press('Enter');
    await expect(page.getByText('Session A message').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Create session B, switch to it (A becomes background)
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Wait for A to complete in background (mock: ~60 chars × 20ms + 300ms delay ≈ 1.5s)
    await page.waitForTimeout(3000);

    // A's sidebar row shows the green "response ready" dot.
    const rowA = page.locator(`[data-testid="session-row-${idA}"]`);
    await expect(rowA.locator('[data-testid="pending-response-dot"]')).toBeVisible({ timeout: 5000 });

    // Clicking A's row switches to it (real user click — no separate toast to click).
    await rowA.click();
    await page.waitForTimeout(500);

    // Verify A's content is visible after switching.
    const contentA = await page.evaluate(() => document.body.innerText);
    expect(contentA).toContain('Session A message');
    expect(contentA).toContain('simulated AI response');

    // Viewing the session dismissed the dot (switchSession clears its
    // pendingResponses entry).
    await expect(rowA.locator('[data-testid="pending-response-dot"]')).toHaveCount(0);
  });

  // ── NEW: reload mid-generation → recovery marker (design §6.2) ──────────

  test('reload mid-generation → recovery marker appears once', async ({ page }) => {
    // Create session
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send a message — user message is persisted to mock's _messages AND localStorage
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Reload recovery test');
    await textarea.press('Enter');
    await expect(page.getByText('Reload recovery test').first()).toBeVisible({ timeout: 5000 });

    // Wait for streaming to start (user message is now in localStorage)
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(200);

    // Reload the page — mock state is restored from localStorage
    await page.reload();
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 2000));

    // Verify the session is restored in the sidebar
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat #1');

    // Verify the recovery system message via the mock DB
    // (robust against active-session timing and rendering state)
    const dbMessages = await page.evaluate(async (id: string) => {
      return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
    }, idA!);

    // The last message should be a system "Generation stopped" marker
    const systemMessages = dbMessages.filter((m) => m.role === 'system');
    expect(systemMessages.length).toBe(1);
    expect(systemMessages[0].content).toContain('Generation stopped');
  });

  test('reload twice mid-generation → recovery marker is idempotent', async ({ page }) => {
    // Create session
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send a message
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Idempotent recovery test');
    await textarea.press('Enter');
    await expect(page.getByText('Idempotent recovery test').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(200);

    // First reload
    await page.reload();
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 2000));

    // First recovery: system message added (verify via DB)
    let dbMessages = await page.evaluate(async (id: string) => {
      return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
    }, idA!);
    let systemMessages = dbMessages.filter((m) => m.role === 'system');
    expect(systemMessages.length).toBe(1);
    expect(systemMessages[0].content).toContain('Generation stopped');

    // Second reload — recovery should be idempotent (no duplicate system message)
    await page.reload();
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 2000));

    dbMessages = await page.evaluate(async (id: string) => {
      return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
    }, idA!);
    systemMessages = dbMessages.filter((m) => m.role === 'system');

    // Exactly 1 system message (idempotent — no duplicate)
    expect(systemMessages.length).toBe(1);
    expect(systemMessages[0].content).toContain('Generation stopped');
  });
});

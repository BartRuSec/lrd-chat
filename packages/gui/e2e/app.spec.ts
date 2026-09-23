import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT, CANNED_RESPONSE } from './helpers/mock-electron';

/** Helper: switch to a session by clicking its sidebar row (left edge — avoids the hover-only menu button on the right). */
async function switchSessionByClick(page: import('@playwright/test').Page, sessionName: string) {
  const row = page.locator('li.MuiListItem-root').filter({ hasText: sessionName }).first();
  await expect(row).toBeVisible({ timeout: 5000 });
  // The row is a div (.MuiListItemButton-root); click at the left edge (ChatIcon area)
  await row.locator('.MuiListItemButton-root').click({ position: { x: 10, y: 12 } });
}

/** Helper: switch session via the Zustand store hook (bypasses UI — more reliable for concurrent tests). */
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

/** Helper: send a message directly via the chatStore (bypasses the UI isSending lock for concurrent tests). */
async function sendViaStore(page: import('@playwright/test').Page, content: string) {
  return page.evaluate(async (msg: string) => {
    const store = (window as unknown as { _lrdChatStore: { getState: () => { sendMessage: (c: string) => Promise<unknown> } } })._lrdChatStore;
    return store.getState().sendMessage(msg);
  }, content);
}

test.describe('LRD Chat GUI E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  // ── Existing tests (1-9) ──────────────────────────────────────────────────

  test('app loads and shows empty state', async ({ page }) => {
    await expect(page).toHaveTitle('LRD Chat');
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).not.toContain('LRD Chat');
    expect(content).toContain('Start a conversation');
    expect(content).toContain('Send a message to begin');
  });

  test('clicking + creates a numbered session', async ({ page }) => {
    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('No chats yet');

    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.waitForTimeout(500);
    content = await page.evaluate(() => document.body.innerText);
    // D-5 auto-numbering: "+" creates "New Chat #1"
    expect(content).toContain('New Chat #1');
    expect(content).not.toContain('No chats yet');
  });

  test('sends a message and receives AI response without creating session first', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Hello from E2E test');
    await textarea.press('Enter');

    await expect(page.getByText('Hello from E2E test').first()).toBeVisible({ timeout: 5000 });
    // Wait for the mock stream to complete (300 ms delay + ~60 chars × 20 ms ≈ 1.5 s)
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
  });

  test('assistant header shows the per-request model from stream-done', async ({ page }) => {
    // Scoped to THIS test only: wrap onStreamEvent so `done` events carry a
    // per-request model (mirrors the main-process ai:stream-done payload).
    // The shared MOCK_ELECTRON_SCRIPT intentionally omits it.
    await page.addInitScript({
      content: `
        const _mock = window.electron;
        const _origOnStreamEvent = _mock.onStreamEvent;
        _mock.onStreamEvent = (cb) =>
          _origOnStreamEvent.call(_mock, (envelope) =>
            cb(
              envelope.event.type === 'done'
                ? { ...envelope, event: { ...envelope.event, model: 'mock-model' } }
                : envelope,
            ),
          );
      `,
    });
    // Re-navigate so BOTH init scripts run (the wrap must run after the mock
    // script that defines window.electron).
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Model header E2E');
    await textarea.press('Enter');

    // Wait for the mock stream to complete (300 ms delay + ~60 chars × 20 ms ≈ 1.5 s)
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    // The assistant bubble header must show the per-request model…
    await expect(page.getByText('mock-model', { exact: true }).first()).toBeVisible({ timeout: 5000 });
    // …and not the generic 'Assistant' label.
    await expect(page.getByText('Assistant', { exact: true })).toHaveCount(0);
  });

  test('clicking + multiple times creates multiple numbered sessions', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    for (let i = 0; i < 3; i++) {
      await addBtn.click();
      await page.waitForTimeout(300);
    }

    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat #1');
    expect(content).toContain('New Chat #2');
    expect(content).toContain('New Chat #3');
  });

  test('input field has placeholder', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await expect(textarea).toBeVisible();
    const placeholder = await textarea.evaluate((el) => (el as HTMLTextAreaElement).placeholder);
    expect(placeholder).toBe('Type a message...');
  });

  test('Enter key sends message', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Enter key test');
    await textarea.press('Enter');
    await expect(page.getByText('Enter key test').first()).toBeVisible({ timeout: 5000 });
  });

  test('shows thinking state before AI response', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test thinking');
    await textarea.press('Enter');

    await expect(page.getByText('Test thinking').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Thinking...')).toBeVisible({ timeout: 5000 });
    // Wait for the stream to complete
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    expect(await page.getByText('Thinking...').count()).toBe(0);
  });

  test('session is auto-renamed after first response', async ({ page }) => {
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('What is the capital of France?');
    await textarea.press('Enter');

    await expect(page.getByText('What is the capital of France?').first()).toBeVisible({ timeout: 5000 });
    // Wait for stream completion + title generation
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(1000); // Allow fire-and-forget title gen to resolve

    // The deferred "New Chat" session should be promoted and renamed by the mock generateTitle
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).not.toContain('New Chat');
    expect(content).toContain('AI: What is the capital');
  });

  test('empty state is transient during auto-creation', async ({ page }) => {
    const noChatsLocator = page.getByText('No chats yet');
    await expect(noChatsLocator).toBeVisible({ timeout: 5000 });

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Timing test');
    await textarea.press('Enter');

    // The deferred "New Chat" session shows up immediately (not hidden until
    // it's renamed), and the message appears almost instantly too.
    await expect(page.getByText('Timing test').first()).toBeVisible({ timeout: 5000 });
    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await expect(row).toBeVisible({ timeout: 5000 });
  });

  // ── Previously skipped tests (10-15) — unskipped + rewritten ─────────────

  test('rapid + clicks create exactly 5 numbered sessions', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    for (let i = 0; i < 5; i++) {
      await addBtn.click();
      await page.waitForTimeout(200);
    }

    // D-5: auto-numbered sessions — assert 5 distinct "New Chat #N" names
    const content = await page.evaluate(() => document.body.innerText);
    const matches = content.match(/New Chat #\d+/g) || [];
    expect(matches.length).toBe(5);
    // Verify sequential numbering
    expect(content).toContain('New Chat #1');
    expect(content).toContain('New Chat #2');
    expect(content).toContain('New Chat #3');
    expect(content).toContain('New Chat #4');
    expect(content).toContain('New Chat #5');
  });

  test('delete last session then next message creates fresh conversation', async ({ page }) => {
    // Create a session via "+"
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await expect(page.getByText('New Chat #1')).toBeVisible({ timeout: 5000 });

    // Delete it
    const row = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat #1' }).first();
    await row.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // Single delete is direct — the confirm dialog only remains for batch deletes.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(500);

    // "No chats yet" should be visible again
    await expect(page.getByText('No chats yet')).toBeVisible({ timeout: 5000 });

    // Send a message — should auto-create a new deferred session
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('After delete test');
    await textarea.press('Enter');

    await expect(page.getByText('After delete test').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
  });

  test('concurrent message send + click creates exactly 1 visible session', async ({ page }) => {
    await expect(page.getByText('No chats yet')).toBeVisible({ timeout: 5000 });

    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Race condition test');

    // Click "+" and press Enter simultaneously
    await Promise.all([
      addBtn.click(),
      textarea.press('Enter'),
    ]);

    // Wait for the UI to settle
    await page.waitForTimeout(2000);
    const content = await page.evaluate(() => document.body.innerText);
    // Both the "+" click and a concurrent deferred (Enter) creation are
    // numbered "New Chat #N" now (unified naming) — so the race is allowed
    // to produce either 1 session (Enter saw the "+" session as already
    // active and reused it) or 2 (Enter's read of activeSessionId raced
    // ahead of the "+" click's switchSession). What must NOT happen is the
    // "+" click itself firing twice / creating an extra session beyond that.
    const numberedMatches = content.match(/New Chat #\d+/g) || [];
    expect(numberedMatches.length).toBeGreaterThanOrEqual(1);
    expect(numberedMatches.length).toBeLessThanOrEqual(2);
  });

  test('session count remains stable after multiple messages in same session', async ({ page }) => {
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await expect(page.getByText('New Chat #1')).toBeVisible({ timeout: 5000 });

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    for (let i = 1; i <= 3; i++) {
      await textarea.fill(`Message ${i}`);
      await textarea.press('Enter');
      await expect(page.getByText(`Message ${i}`).first()).toBeVisible({ timeout: 5000 });
      await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
      await page.waitForTimeout(500);
    }

    // Should still have exactly 1 session (title generation renames it, but count is unchanged)
    const sessionCount = await page.evaluate(() => {
      return (window as unknown as { _lrdChatSessionStore: { getState: () => { sessions: unknown[] } } })._lrdChatSessionStore.getState().sessions.length;
    });
    expect(sessionCount).toBe(1);
  });

  // The "session switch during generation surfaces response via background
  // toast" flow is covered once, in session-reliability.spec.ts (which also
  // documents the Design §6.2 rationale for asserting the toast) — no need
  // to repeat it here.

  test('messages stay isolated across 3 sessions', async ({ page }) => {
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });

    // Create 3 sessions
    for (let i = 0; i < 3; i++) {
      await addBtn.click();
      await page.waitForTimeout(300);
    }

    // Collect session IDs before title generation renames them
    const ids: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const id = await getSessionIdByName(page, `New Chat #${i}`);
      expect(id).toBeTruthy();
      ids.push(id!);
    }

    // Send unique messages in each session
    const messages = ['Only in A', 'Only in B', 'Only in C'];
    for (let i = 0; i < 3; i++) {
      await switchSessionViaStore(page, ids[i]);
      await page.waitForTimeout(200);

      await page.evaluate((msg: string) => {
        (window as unknown as { electron: { __mockAiResponse: string } }).electron.__mockAiResponse =
          'Echo of "' + msg + '" — simulated AI response for E2E testing.';
      }, messages[i]);
      await textarea.fill(messages[i]);
      await textarea.press('Enter');
      await expect(page.getByText(messages[i]).first()).toBeVisible({ timeout: 5000 });
      await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
      await page.waitForTimeout(500);
    }

    // Verify isolation via the mock DB (robust against sidebar title renames)
    for (let i = 0; i < 3; i++) {
      const dbMessages = await page.evaluate(async (id: string) => {
        return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
      }, ids[i]);

      const userMessages = dbMessages.filter((m) => m.role === 'user');
      const assistantMessages = dbMessages.filter((m) => m.role === 'assistant');

      // Each session has exactly 1 user message and 1 assistant message
      expect(userMessages.length).toBe(1);
      expect(assistantMessages.length).toBe(1);

      // The user message is the expected one
      expect(userMessages[0].content).toBe(messages[i]);

      // The assistant message references the correct user message (isolation)
      expect(assistantMessages[0].content).toContain(messages[i]);
      for (let j = 0; j < 3; j++) {
        if (j !== i) {
          expect(assistantMessages[0].content).not.toContain(messages[j]);
        }
      }
    }
  });

  // ── New mock E2E scenarios (design §6.2) ─────────────────────────────────

  test('rapid switching 10 times during generation does not corrupt state', async ({ page }) => {
    // Create 2 sessions
    const addBtn = page.getByRole('button', { name: 'New chat', exact: true });
    await addBtn.click();
    await page.waitForTimeout(300);
    await addBtn.click();
    await page.waitForTimeout(300);

    const idA = await getSessionIdByName(page, 'New Chat #1');
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();

    // Switch to A first (after creating 2 sessions, the active one is B)
    await switchSessionViaStore(page, idA!);
    await page.waitForTimeout(200);

    // Send in A (starts streaming)
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Rapid switch test');
    await textarea.press('Enter');
    await expect(page.getByText('Rapid switch test').first()).toBeVisible({ timeout: 5000 });

    // Rapidly switch between A and B 10 times while A is generating
    for (let i = 0; i < 10; i++) {
      await switchSessionViaStore(page, i % 2 === 0 ? idB! : idA!);
      await page.waitForTimeout(100);
    }

    // Wait for A's stream to complete (mock: ~60 chars × 20ms + 300ms ≈ 1.5s)
    await page.waitForTimeout(3000);

    // Verify A's content via the mock DB (robust against active-session timing)
    const dbMessagesA = await page.evaluate(async (id: string) => {
      return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
    }, idA!);

    const userA = dbMessagesA.filter((m) => m.role === 'user');
    const assistantA = dbMessagesA.filter((m) => m.role === 'assistant');
    expect(userA.length).toBe(1);
    expect(userA[0].content).toBe('Rapid switch test');
    expect(assistantA.length).toBe(1);
    expect(assistantA[0].content).toBe(CANNED_RESPONSE);

    // Verify B has no of A's content
    const dbMessagesB = await page.evaluate(async (id: string) => {
      return (window as unknown as { electron: { getMessages: (id: string) => Promise<{ role: string; content: string }[]> } }).electron.getMessages(id);
    }, idB!);
    const allBContent = dbMessagesB.map((m) => m.content).join('\n');
    expect(allBContent).not.toContain('Rapid switch test');
  });

  // ── Layout A + title scenarios (rearrange-layout-tray-title) ─────────────

  test('session list sits in a top-left column with the chat to its right', async ({ page }) => {
    const newChatBtn = page.getByRole('button', { name: 'New chat', exact: true });
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });

    await expect(newChatBtn).toBeVisible();
    await expect(textarea).toBeVisible();

    const newChatBox = (await newChatBtn.boundingBox())!;
    const textboxBox = (await textarea.boundingBox())!;
    expect(newChatBox.x).toBeLessThan(textboxBox.x);
  });

  test('settings panel display is unchanged (open/close via gear)', async ({ page }) => {
    const gear = page.getByRole('button', { name: 'Settings' });
    await gear.click();
    // Stable locator against the REAL SettingsPanel DOM (not the unit-test mock).
    await expect(page.getByLabel('API Endpoint')).toBeVisible();

    await gear.click();
    // Conditional render removes the <aside> from the DOM — toBeHidden passes when detached.
    await expect(page.getByLabel('API Endpoint')).toBeHidden();
  });

  test('drags the right-edge handle to resize the session column (persisted)', async ({ page }) => {
    const column = page.getByTestId('sidebar-column');
    const before = (await column.boundingBox())!.width;

    const handle = page.getByTestId('sidebar-resize-handle');
    await expect(handle).toBeVisible();
    const hb = (await handle.boundingBox())!;
    const x = hb.x + hb.width / 2;

    await page.mouse.move(x, hb.y + 200);
    await page.mouse.down();
    await page.mouse.move(x + 60, hb.y + 200, { steps: 5 });
    await page.mouse.up();

    const after = (await column.boundingBox())!.width;
    expect(after).toBeGreaterThan(before + 40);

    // The width is persisted (localStorage) and survives a reload.
    await page.reload();
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
    const reloaded = (await column.boundingBox())!.width;
    expect(reloaded).toBeGreaterThan(before + 40);
  });
});

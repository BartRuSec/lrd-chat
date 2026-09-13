import { test, expect } from '@playwright/test';

/**
 * Unified E2E mock for window.electron — session-reliability variant.
 *
 * Differences from app.spec.ts mock:
 *  – localStorage persistence layer (for reload-mid-generation tests)
 *  – `__clearMockState()` helper to reset between tests within the same context
 *
 * Capabilities (design §6.2):
 *  – Per-session concurrent stream timers
 *  – Per-session abortStream (no done/error emitted)
 *  – generateTitle (deterministic)
 *  – __timeOffset hook (Date.now patched)
 *  – Response includes user content for isolation assertions
 */
const MOCK_ELECTRON_SCRIPT = `
// ── Date.now offset hook ──
const _originalNow = Date.now;
Date.now = function () { return _originalNow() + (window.__timeOffset || 0); };

// ── localStorage persistence (for reload-mid-generation tests) ──
const __MOCK_STATE_KEY = '__e2e_mock_state__';
function __saveMockState() {
  try {
    localStorage.setItem(__MOCK_STATE_KEY, JSON.stringify({
      sessions: window.electron._sessions,
      messages: window.electron._messages,
    }));
  } catch (e) { /* ignore */ }
}
function __restoreMockState() {
  try {
    const raw = localStorage.getItem(__MOCK_STATE_KEY);
    if (raw) {
      const state = JSON.parse(raw);
      window.electron._sessions = state.sessions || [];
      window.electron._messages = state.messages || {};
    }
  } catch (e) { /* ignore */ }
}
window.__clearMockState = function () {
  localStorage.removeItem(__MOCK_STATE_KEY);
  window.electron._sessions = [];
  window.electron._messages = {};
};

window.electron = {
  _sessions: [],
  _messages: {},
  _streamIntervals: {},
  _streamingCallbacks: [],
  _doneCallbacks: [],
  _errorCallbacks: [],
  _thinkingCallbacks: [],
  _thinkingDoneCallbacks: [],
  _modelLoadedCallbacks: [],
  _modelUnloadedCallbacks: [],
  _toolCallCallbacks: [],
  _toolResultCallbacks: [],
  _abortedSessionIds: new Set(),
  __timeOffset: 0,

  createSession(name, model, systemPrompt) {
    const session = {
      id: 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name, model, systemPrompt: systemPrompt || '',
      createdAt: Date.now(), updatedAt: Date.now()
    };
    this._sessions.push(session);
    this._messages[session.id] = [];
    __saveMockState();
    return Promise.resolve(session);
  },

  deleteSession(id) {
    this._sessions = this._sessions.filter(s => s.id !== id);
    delete this._messages[id];
    if (this._streamIntervals[id]) {
      clearInterval(this._streamIntervals[id]);
      delete this._streamIntervals[id];
    }
    __saveMockState();
    return Promise.resolve();
  },

  renameSession(id, name) {
    const session = this._sessions.find(s => s.id === id);
    if (session) { session.name = name; session.updatedAt = Date.now(); }
    __saveMockState();
    return Promise.resolve();
  },

  getSession(id) {
    return Promise.resolve(this._sessions.find(s => s.id === id) || null);
  },

  getAllSessions() {
    return Promise.resolve([...this._sessions].sort((a, b) => b.updatedAt - a.updatedAt));
  },

  getMessages(sessionId) {
    return Promise.resolve(this._messages[sessionId] || []);
  },

  addMessage(message) {
    if (!this._messages[message.sessionId]) this._messages[message.sessionId] = [];
    const msg = { ...message, createdAt: Date.now() };
    this._messages[message.sessionId].push(msg);
    __saveMockState();
    return Promise.resolve(msg);
  },

  streamMessage(sessionId, messages, apiEndpoint, temperature, maxTokens, model) {
    if (this._abortedSessionIds.has(sessionId)) return;
    const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
    const userContent = lastUserMsg ? lastUserMsg.content : '';
    const response = 'Echo of "' + userContent + '" — simulated AI response for E2E testing.';
    const chunks = response.split('');
    let i = 0;

    setTimeout(() => {
      if (this._abortedSessionIds.has(sessionId)) return;
      this._thinkingCallbacks.forEach(cb => cb({ sessionId }));
    }, 100);

    setTimeout(() => {
      if (this._abortedSessionIds.has(sessionId)) return;
      this._thinkingDoneCallbacks.forEach(cb => cb({ sessionId }));
      this._streamIntervals[sessionId] = setInterval(() => {
        if (this._abortedSessionIds.has(sessionId)) {
          clearInterval(this._streamIntervals[sessionId]);
          delete this._streamIntervals[sessionId];
          return;
        }
        if (i < chunks.length) {
          this._streamingCallbacks.forEach(cb => cb({ sessionId, chunk: chunks[i] }));
          i++;
        } else {
          clearInterval(this._streamIntervals[sessionId]);
          delete this._streamIntervals[sessionId];
          this._doneCallbacks.forEach(cb => cb({ sessionId, content: response }));
        }
      }, 20);
    }, 300);
  },

  abortStream(sessionId) {
    this._abortedSessionIds.add(sessionId);
    if (this._streamIntervals[sessionId]) {
      clearInterval(this._streamIntervals[sessionId]);
      delete this._streamIntervals[sessionId];
    }
  },

  onStreamChunk(cb) { this._streamingCallbacks.push(cb); return () => { this._streamingCallbacks = this._streamingCallbacks.filter(c => c !== cb); }; },
  onStreamDone(cb) { this._doneCallbacks.push(cb); return () => { this._doneCallbacks = this._doneCallbacks.filter(c => c !== cb); }; },
  onStreamError(cb) { this._errorCallbacks.push(cb); return () => { this._errorCallbacks = this._errorCallbacks.filter(c => c !== cb); }; },
  onStreamThinking(cb) { this._thinkingCallbacks.push(cb); return () => { this._thinkingCallbacks = this._thinkingCallbacks.filter(c => c !== cb); }; },
  onStreamThinkingDone(cb) { this._thinkingDoneCallbacks.push(cb); return () => { this._thinkingDoneCallbacks = this._thinkingDoneCallbacks.filter(c => c !== cb); }; },
  onStreamToolCall(cb) {
    this._toolCallCallbacks.push(cb);
    return () => { this._toolCallCallbacks = this._toolCallCallbacks.filter(c => c !== cb); };
  },
  onStreamToolResult(cb) {
    this._toolResultCallbacks.push(cb);
    return () => { this._toolResultCallbacks = this._toolResultCallbacks.filter(c => c !== cb); };
  },
  mcpList() { return Promise.resolve([]); },
  mcpStatus() { return Promise.resolve([]); },
  mcpAdd() { return Promise.resolve(null); },
  mcpDelete() { return Promise.resolve(); },
  mcpSetEnabled() { return Promise.resolve(); },
  mcpConnect() { return Promise.resolve(null); },
  mcpDisconnect() { return Promise.resolve(); },

  unloadModel() { setTimeout(() => { this._modelUnloadedCallbacks.forEach(cb => cb({ success: true })); }, 100); },
  loadModel(apiEndpoint, model) { setTimeout(() => { this._modelLoadedCallbacks.forEach(cb => cb({ success: true, model })); }, 200); },
  onModelLoaded(cb) { this._modelLoadedCallbacks.push(cb); return () => { this._modelLoadedCallbacks = this._modelLoadedCallbacks.filter(c => c !== cb); }; },
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelUnloadedCallbacks.filter(c => c !== cb); }; },

  addAttachment() { return Promise.resolve(); },
  getFile() { return Promise.resolve({ data: new Uint8Array(), mime: '' }); },
  getAvailableModels() { return Promise.resolve([{ id: 'model-1', name: 'Model 1', ownedBy: 'test' }, { id: 'model-2', name: 'Model 2', ownedBy: 'test' }]); },
  generateTitle(options) { return Promise.resolve('AI: ' + options.userMessage.slice(0, 24)); },
};

// Restore persisted state (for reload tests)
__restoreMockState();
`;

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
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');

    // Delete via sidebar
    const sessionItem = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await expect(sessionItem).toBeVisible({ timeout: 5000 });
    await sessionItem.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(500);

    content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Start a conversation');
    expect(content).toContain('Send a message to begin');
  });

  test('delete session, create new session → no old messages appear', async ({ page }) => {
    // Create
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    // Delete
    const sessionItem = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat' }).first();
    await sessionItem.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.waitForTimeout(500);

    // Create new
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');
    expect(content).toContain('Start a conversation');
  });

  test('click "+" when no sessions exist → session is created and visible', async ({ page }) => {
    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('No chats yet');

    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('New Chat');
    expect(content).not.toContain('No chats yet');
    expect(content).toContain('Start a conversation');
  });

  // ── NEW: delete active generating session ────────────────────────────────

  test('delete active generating session → no orphan stream events, chat shows empty state', async ({ page }) => {
    // Create session
    await page.getByRole('button', { name: 'Add' }).click();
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
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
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
    await page.getByRole('button', { name: 'Add' }).click();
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
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Delete session A (background, still generating)
    const sessionA = page.locator('li.MuiListItem-root').filter({ hasText: 'New Chat #1' }).first();
    await sessionA.locator('button[aria-label^="Menu for"]').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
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

  // ── UNSKIP + REWRITE: toast-based assertion (design §6.2) ────────────────

  test('response appears in correct session after switching during generation (toast)', async ({ page }) => {
    // Create session A
    await page.getByRole('button', { name: 'Add' }).click();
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
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Wait for A to complete in background (mock: ~60 chars × 20ms + 300ms delay ≈ 1.5s)
    await page.waitForTimeout(3000);

    // Design §6.2: assert the background toast, NOT inline text
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Response for');
    expect(content).toContain('is ready');

    // Click the toast → switches to A
    const toast = page.getByText(/Response for .* is ready/).first();
    if (await toast.isVisible().catch(() => false)) {
      await toast.click();
      await page.waitForTimeout(500);
    }

    // Verify A's content is visible after toast click
    const contentA = await page.evaluate(() => document.body.innerText);
    expect(contentA).toContain('Session A message');
    expect(contentA).toContain('simulated AI response');
  });

  // ── NEW: reload mid-generation → recovery marker (design §6.2) ──────────

  test('reload mid-generation → recovery marker appears once', async ({ page }) => {
    // Create session
    await page.getByRole('button', { name: 'Add' }).click();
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
    await page.getByRole('button', { name: 'Add' }).click();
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

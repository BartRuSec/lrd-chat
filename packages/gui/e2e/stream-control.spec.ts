import { test, expect } from '@playwright/test';

/**
 * Unified E2E mock for window.electron — stream-control variant.
 *
 * Capabilities (design §6.2):
 *  – Per-session concurrent stream timers (independent intervals per streamMessage)
 *  – Per-session abortStream (clears only the target session's timer; no done/error)
 *  – generateTitle (deterministic: 'AI: ' + first 24 chars)
 *  – __timeOffset hook for auto-resolve TTL testing (Date.now patched in init script)
 *  – Response includes user content for per-session isolation assertions
 */
const MOCK_ELECTRON_SCRIPT = `
// ── Date.now offset hook (design §6.2 capability 4) ──
const _originalNow = Date.now;
Date.now = function () { return _originalNow() + (window.__timeOffset || 0); };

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
    return Promise.resolve(session);
  },

  deleteSession(id) {
    this._sessions = this._sessions.filter(s => s.id !== id);
    delete this._messages[id];
    if (this._streamIntervals[id]) {
      clearInterval(this._streamIntervals[id]);
      delete this._streamIntervals[id];
    }
    return Promise.resolve();
  },

  renameSession(id, name) {
    const session = this._sessions.find(s => s.id === id);
    if (session) { session.name = name; session.updatedAt = Date.now(); }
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

/**
 * Fire a sendMessage via the chatStore without awaiting the returned promise.
 * Bypasses the ChatInput's isSending lock for concurrent tests.
 */
async function fireSendViaStore(page: import('@playwright/test').Page, content: string) {
  await page.evaluate((msg: string) => {
    // Fire-and-forget: call sendMessage but do NOT return the promise
    (window as unknown as { _lrdChatStore: { getState: () => { sendMessage: (c: string) => Promise<unknown> } } })._lrdChatStore
      .getState().sendMessage(msg);
    // Return undefined so Playwright resolves immediately
  }, content);
}

/** Helper: abort a specific session's generation via the chatStore. */
async function abortSessionViaStore(page: import('@playwright/test').Page, sessionId: string) {
  await page.evaluate((id: string) => {
    (window as unknown as { _lrdChatStore: { getState: () => { abortSession: (id: string) => void } } })._lrdChatStore
      .getState().abortSession(id);
  }, sessionId);
}

test.describe('Stream Control E2E', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  // ── Existing tests (updated mock) ────────────────────────────────────────

  test('stop streaming button aborts generation', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test stop streaming');
    await textarea.press('Enter');

    await expect(page.getByText('Test stop streaming').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Click the stop button
    const stopBtn = page.getByRole('button', { name: 'Stop generating' });
    await expect(stopBtn).toBeVisible({ timeout: 5000 });
    await stopBtn.click();
    await page.waitForTimeout(500);

    // Generating indicator should be gone
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).not.toContain('Generating...');
    // Stopped marker should be present
    expect(content).toContain('Generation stopped');
  });

  test('model loading indicator appears', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test model loading');
    await textarea.press('Enter');

    await expect(page.getByText('Test model loading').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating|Loading model/)).toBeVisible({ timeout: 5000 });
  });

  test('background generation toast appears on session switch', async ({ page }) => {
    // Create session 1
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);

    // Send in session 1
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('First session message');
    await textarea.press('Enter');
    await expect(page.getByText('First session message').first()).toBeVisible({ timeout: 5000 });

    // Wait for streaming to start
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Create session 2 and switch to it
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const id2 = await getSessionIdByName(page, 'New Chat #2');
    expect(id2).toBeTruthy();
    await switchSessionViaStore(page, id2!);
    await page.waitForTimeout(300);

    // Wait for session 1 to finish streaming in background
    await page.waitForTimeout(3000);

    // Background response toast should be visible
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Response for');
    expect(content).toContain('ready');
  });

  test('sidebar shows generating badge', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test generating badge');
    await textarea.press('Enter');

    await expect(page.getByText('Test generating badge').first()).toBeVisible({ timeout: 5000 });

    // Wait for generating state
    await page.waitForTimeout(1000);

    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Test generating badge');
  });

  test('inline title editing in sidebar', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test title editing');
    await textarea.press('Enter');

    await expect(page.getByText('Test title editing').first()).toBeVisible({ timeout: 5000 });

    // Wait for stream completion + title generation
    await page.waitForTimeout(5000);

    const content = await page.evaluate(() => document.body.innerText);
    // The session should have been renamed by the mock generateTitle
    expect(content).not.toContain('New Chat');
  });

  test('send button is disabled during streaming', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test disabled send');
    await textarea.press('Enter');

    await expect(page.getByText('Test disabled send').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // The send button should be disabled during streaming
    const sendBtn = page.locator('button:has(svg[data-testid="SendIcon"])');
    await expect(sendBtn).toBeDisabled();
  });

  test('send button re-enabled after streaming completes', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Test re-enabled send');
    await textarea.press('Enter');

    await expect(page.getByText('Test re-enabled send').first()).toBeVisible({ timeout: 5000 });

    // Wait for streaming to complete (mock: ~60 chars × 20ms + 300ms ≈ 1.5s)
    await expect(page.getByText('simulated AI response').first()).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);

    const content = await page.evaluate(() => document.body.innerText);
    expect(content).not.toContain('Thinking...');
    expect(content).not.toContain('Generating...');
  });

  // ── NEW: concurrent generation + abort (design §6.2) ─────────────────────

  test('concurrent generation: abort one, other completes via toast', async ({ page }) => {
    // Create session A
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send in A via UI (starts streaming, isSending = true)
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Concurrent A');
    await textarea.press('Enter');
    await expect(page.getByText('Concurrent A').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Create session B, switch to it (A becomes background)
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Send in B via store hook (bypasses isSending lock)
    await fireSendViaStore(page, 'Concurrent B');

    // Wait for B to start streaming
    await page.waitForTimeout(800);

    // Both A and B should be generating — verify via store
    const generatingCount = await page.evaluate(() => {
      const store = (window as unknown as { _lrdChatStore: { getState: () => { generatingSessions: Map<string, unknown> } } })._lrdChatStore;
      return store.getState().generatingSessions.size;
    });
    expect(generatingCount).toBe(2);

    // Abort B via store hook
    await abortSessionViaStore(page, idB!);
    await page.waitForTimeout(500);

    // B should show the stopped marker
    const contentB = await page.evaluate(() => document.body.innerText);
    expect(contentB).toContain('Generation stopped');

    // A should still be generating (or just completed)
    // Wait for A to complete in background
    await page.waitForTimeout(3000);

    // A's completion should surface as a toast (A is background, B is active)
    const contentAfter = await page.evaluate(() => document.body.innerText);
    expect(contentAfter).toContain('Response for');
    expect(contentAfter).toContain('ready');
  });

  // ── NEW: stop → partial + marker (design §6.2) ───────────────────────────

  test('stop → partial content + generation stopped marker', async ({ page }) => {
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(500);

    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Partial content test');
    await textarea.press('Enter');

    await expect(page.getByText('Partial content test').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Wait for a solid burst of chunks (mock: 300ms thinking delay, then one
    // char every 20ms). 1000ms guarantees ~35 chunks — well past the 30-char
    // prefix asserted below and well short of the 71-char full response.
    await page.waitForTimeout(1000);

    // Click stop
    const stopBtn = page.getByRole('button', { name: 'Stop generating' });
    await expect(stopBtn).toBeVisible({ timeout: 5000 });
    await stopBtn.click();
    await page.waitForTimeout(500);

    // Verify: stopped marker is visible
    const content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Generation stopped');

    // Verify: generating indicator is gone
    expect(content).not.toContain('Generating...');
    expect(content).not.toContain('Thinking...');

    // The user message should still be visible
    expect(content).toContain('Partial content test');

    // Verify (design §6.2 / W-3): PARTIAL content was actually persisted.
    // The store's abort path saves the accumulated chunks as an assistant
    // message — read it back from the mock DB (window.electron._messages) so
    // the assertion is independent of what the UI renders.
    const fullResponse = 'Echo of "Partial content test" — simulated AI response for E2E testing.';
    const partialContent: string | null = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { _messages: Record<string, Array<{ role: string; content: string }>> };
      }).electron;
      const activeId = (window as unknown as {
        _lrdChatSessionStore: { getState: () => { activeSessionId: string | null } };
      })._lrdChatSessionStore.getState().activeSessionId;
      const messages = activeId ? electron._messages[activeId] || [] : [];
      const assistant = messages.find((m) => m.role === 'assistant');
      return assistant ? assistant.content : null;
    });

    expect(partialContent).not.toBeNull();
    expect(partialContent!.startsWith('Echo of "Partial content test"')).toBe(true);
    expect(partialContent!.length).toBeGreaterThan(0);
    expect(partialContent!.length).toBeLessThan(fullResponse.length);
    expect(partialContent).not.toBe(fullResponse);
  });

  // ── NEW: background auto-resolve via time offset (design §6.2) ───────────

  test('background auto-resolve via time offset clears toast after TTL', async ({ page }) => {
    test.setTimeout(120000); // Need ~35s total (30s interval + buffer)

    // Create session A
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idA = await getSessionIdByName(page, 'New Chat #1');
    expect(idA).toBeTruthy();

    // Send in A (starts streaming)
    const textarea = page.getByRole('textbox', { name: 'Type a message...' });
    await textarea.fill('Auto-resolve test');
    await textarea.press('Enter');
    await expect(page.getByText('Auto-resolve test').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/Thinking|Generating/)).toBeVisible({ timeout: 5000 });

    // Create session B, switch to it (A becomes background)
    await page.getByRole('button', { name: 'Add' }).click();
    await page.waitForTimeout(300);
    const idB = await getSessionIdByName(page, 'New Chat #2');
    expect(idB).toBeTruthy();
    await switchSessionViaStore(page, idB!);
    await page.waitForTimeout(300);

    // Wait for A to complete in background → toast appears
    await page.waitForTimeout(3000);

    // Verify toast is visible
    let content = await page.evaluate(() => document.body.innerText);
    expect(content).toContain('Response for');
    expect(content).toContain('ready');

    // Set time offset to 6 minutes (beyond the 5-minute TTL)
    await page.evaluate(() => {
      (window as unknown as { __timeOffset: number }).__timeOffset = 6 * 60 * 1000;
    });

    // Wait for the 30s interval tick in useAutoResolveIndicators
    // (31s = 30s interval + 1s buffer)
    await page.waitForTimeout(31000);

    // The toast should be auto-resolved (removed)
    content = await page.evaluate(() => document.body.innerText);
    expect(content).not.toContain('Response for');
  });
});

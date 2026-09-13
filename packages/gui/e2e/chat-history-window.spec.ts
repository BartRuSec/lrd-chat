import { test, expect } from '@playwright/test';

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

const MOCK_ELECTRON_SCRIPT = `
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
  __streamCalls: [],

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
    this.__streamCalls.push({ sessionId, messages: messages.slice() });

    if (this._abortedSessionIds.has(sessionId)) return;

    const lastUserMsg = [...messages].reverse().find(m => m.role === 'user');
    const userContent = lastUserMsg ? lastUserMsg.content : '';
    const response = 'Echo of "' + userContent + '" — simulated AI response.';
    const chunks = response.split('');
    let i = 0;

    setTimeout(() => {
      if (this._abortedSessionIds.has(sessionId)) return;
      this._thinkingCallbacks.forEach(cb => cb({ sessionId }));
    }, 50);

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
      }, 10);
    }, 150);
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

  getAvailableModels() {
    return Promise.resolve([
      { id: 'e2e-model', name: 'e2e-model', ownedBy: '', maxContextTokens: 260 }
    ]);
  },

  loadModel() {
    setTimeout(() => {
      this._modelLoadedCallbacks.forEach(cb => cb({ success: true }));
    }, 50);
    return Promise.resolve();
  },

  unloadModel() {
    setTimeout(() => {
      this._modelUnloadedCallbacks.forEach(cb => cb({ success: true }));
    }, 50);
    return Promise.resolve();
  },

  onModelLoaded(cb) { this._modelLoadedCallbacks.push(cb); return () => { this._modelLoadedCallbacks = this._modelLoadedCallbacks.filter(c => c !== cb); }; },
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelUnloadedCallbacks.filter(c => c !== cb); }; },

  testConnection() {
    return Promise.resolve({ success: true, models: [{ id: 'e2e-model', name: 'e2e-model', ownedBy: '', maxContextTokens: 260 }] });
  },

  generateTitle() {
    return Promise.resolve('Test Title');
  },

  checkModelLoaded() {
    return Promise.resolve(true);
  },

  clearChat() {
    return Promise.resolve();
  }
};
`;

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
    await expect(page.getByText(/Echo of "Hello, this is turn one"/)).toBeVisible({ timeout: 5000 });

    // Turn 2
    await input.fill('And this is turn two');
    await input.press('Enter');

    // Wait for assistant bubble (turn 2 response)
    await expect(page.getByText(/Echo of "And this is turn two"/)).toBeVisible({ timeout: 5000 });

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
      (m) => m.role === 'assistant' && m.content.includes('Echo of "Hello, this is turn one"'),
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
      await expect(page.getByText(new RegExp(`Echo of "Turn ${i}`))).toBeVisible({ timeout: 5000 });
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
    await expect(page.getByText(/Echo of "Generating test"/)).toBeVisible({ timeout: 5000 });

    // After done, the indicator should be gone
    await expect(generatingIndicator).not.toBeVisible();

    // Exactly 1 stream call
    const callCount = await page.evaluate(() => (window as any).electron.__streamCalls.length);
    expect(callCount).toBe(1);
  });
});

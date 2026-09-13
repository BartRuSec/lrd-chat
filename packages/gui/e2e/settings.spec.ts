import { test, expect } from '@playwright/test';

/**
 * E2E spec — GUI endpoint settings visibility + model-selection gating.
 *
 * Verifies (via an injected window.electron mock):
 *  1. Reachability: gear icon → Dialog → SettingsPanel visible.
 *  2. Save + re-check: save valid endpoint → snackbar.
 *  3. Gating — not connected: getAvailableModels rejects → hint + buttons.
 *  4. Gating — Open Settings shortcut: hint button opens Dialog.
 *  5. Gating — connected: getAvailableModels resolves → selector enabled.
 *  6. Gating — Retry: from not-connected, click Retry (mock resolves) → connected.
 *  7. Test connection (pre-save probe): failing mock → error; passing → success.
 */

/**
 * Configurable mock electron script.
 *
 * `__modelsReject` (default false): when true, `getAvailableModels` rejects
 * with a network error. When false, it resolves with a model list.
 *
 * `__testConnectionOk` (default true): when true, `testConnection` resolves
 * with a success shape. When false, it resolves with a failure shape.
 */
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

  // ── Configurable flags (set from test via page.evaluate) ──
  __modelsReject: false,
  __testConnectionOk: true,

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

  streamMessage(sessionId, messages, apiEndpoint, temperature, maxTokens, model, apiKey) {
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

  // ── Configurable: rejects when __modelsReject is true ──
  getAvailableModels(apiEndpoint, apiKey) {
    if (this.__modelsReject) {
      return Promise.reject(new Error('Connection refused'));
    }
    return Promise.resolve([
      { id: 'e2e-model-1', name: 'E2E Model 1', ownedBy: 'test' },
      { id: 'e2e-model-2', name: 'E2E Model 2', ownedBy: 'test' },
    ]);
  },

  loadModel(apiEndpoint, model, apiKey) {
    setTimeout(() => {
      this._modelLoadedCallbacks.forEach(cb => cb({ success: true, model }));
    }, 50);
    return Promise.resolve();
  },

  unloadModel(apiEndpoint, apiKey) {
    setTimeout(() => {
      this._modelUnloadedCallbacks.forEach(cb => cb({ success: true }));
    }, 50);
    return Promise.resolve();
  },

  onModelLoaded(cb) { this._modelLoadedCallbacks.push(cb); return () => { this._modelLoadedCallbacks = this._modelLoadedCallbacks.filter(c => c !== cb); }; },
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelUnloadedCallbacks.filter(c => c !== cb); }; },

  // ── Configurable: uses corrected EndpointCheckResult shape ──
  testConnection(apiEndpoint, apiKey) {
    if (this.__testConnectionOk) {
      return Promise.resolve({
        ok: true,
        isOpenAICompatible: true,
        supportsModelManagement: true,
        models: [
          { id: 'e2e-model-1', name: 'E2E Model 1', ownedBy: 'test' },
        ],
      });
    }
    return Promise.resolve({
      ok: false,
      errorKind: 'unreachable',
      message: 'Connection refused',
    });
  },

  generateTitle(options) {
    return Promise.resolve('AI: ' + options.userMessage.slice(0, 24));
  },

  addAttachment() { return Promise.resolve(); },
  getFile() { return Promise.resolve({ data: new Uint8Array(), mime: '' }); },

  // Required by the blur-save path: updateSetting('apiKey', …) calls
  // electron.saveApiKey(...) synchronously on each valid field blur.
  saveApiKey() { return Promise.resolve(); },
  loadApiKey() { return Promise.resolve(null); },
};
`;

test.describe('Settings visibility + model-selection gating', () => {
  /**
   * Helper: set up a fresh page with the mock electron script and optional
   * flags. The init script runs before page load, so flags are in effect
   * for the initial checkBackendConnection on mount.
   */
  async function setupPage(
    page: import('@playwright/test').Page,
    opts?: { modelsReject?: boolean; testConnectionOk?: boolean },
  ) {
    const flagSnippet = `
      window.electron.__modelsReject = ${opts?.modelsReject ?? false};
      window.electron.__testConnectionOk = ${opts?.testConnectionOk ?? true};
    `;
    await page.addInitScript(MOCK_ELECTRON_SCRIPT + flagSnippet);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
  }

  // ── 1. Reachability ───────────────────────────────────────────────────────

  test('gear icon visible → click → Dialog opens showing SettingsPanel', async ({ page }) => {
    await setupPage(page);

    // Gear icon (Settings) should be visible in the AppBar
    const settingsIcon = page.getByRole('button', { name: 'Settings' });
    await expect(settingsIcon).toBeVisible({ timeout: 5000 });

    // Click it → Dialog opens
    await settingsIcon.click();

    // SettingsPanel content becomes visible inside the Dialog
    const apiEndpointField = page.getByLabel('API endpoint');
    await expect(apiEndpointField).toBeVisible({ timeout: 5000 });

    const apiKeyField = page.getByLabel('API key');
    await expect(apiKeyField).toBeVisible({ timeout: 5000 });

    const testConnectionBtn = page.getByRole('button', { name: 'Test connection' });
    await expect(testConnectionBtn).toBeVisible({ timeout: 5000 });
  });

  // ── 2. Blur autosave ──────────────────────────────────────────────────────

  test('blur valid endpoint autosaves without error (Save button gone)', async ({ page }) => {
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // The Save button must be gone entirely.
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);

    // Blur the endpoint field → autosave.
    await page.getByLabel('API endpoint').blur();

    // Field still shows a valid URL, no red error border, no "Settings saved" snackbar.
    await expect(page.getByLabel('API endpoint')).toHaveValue(/http/);
    await expect(page.getByLabel('API endpoint')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Settings saved')).toHaveCount(0);
  });

  test('invalid endpoint on blur shows red border, no save', async ({ page }) => {
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Set an invalid endpoint and blur.
    await page.getByLabel('API endpoint').fill('not-a-url');
    await page.getByLabel('API endpoint').blur();

    // Red border (MUI sets aria-invalid=true on the input when error is true).
    await expect(page.getByLabel('API endpoint')).toHaveAttribute('aria-invalid', 'true');
    // No success snackbar.
    await expect(page.getByText('Settings saved')).toHaveCount(0);
  });

  // ── 3. Gating — not connected ─────────────────────────────────────────────

  test('not connected: getAvailableModels rejects → hint + Open Settings + Retry visible, selector disabled', async ({ page }) => {
    // Mock rejects from the start → initial check on mount fails
    await setupPage(page, { modelsReject: true });

    // The not-connected hint should be visible
    const hint = page.getByText('Not connected to the AI backend');
    await expect(hint).toBeVisible({ timeout: 10000 });

    // Open Settings button
    await expect(page.getByText('Open Settings')).toBeVisible();

    // Retry button
    await expect(page.getByText('Retry')).toBeVisible();

    // The model selector (combobox) should be disabled
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeDisabled();
  });

  // ── 4. Gating — Open Settings shortcut ────────────────────────────────────

  test('not connected → click Open Settings → Dialog opens', async ({ page }) => {
    // Mock rejects from the start
    await setupPage(page, { modelsReject: true });

    // Wait for the not-connected state
    await expect(page.getByText('Not connected to the AI backend')).toBeVisible({ timeout: 10000 });

    // Click "Open Settings" from the hint
    await page.getByText('Open Settings').click();

    // Dialog opens with the settings panel
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });
  });

  // ── 5. Gating — connected ─────────────────────────────────────────────────

  test('connected: getAvailableModels resolves → selector enabled + populated', async ({ page }) => {
    // Default mock resolves — the initial check on mount should connect
    await setupPage(page);

    // The combobox should be enabled (connected)
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 10000 });

    // The not-connected hint should NOT be visible
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);
  });

  // ── 6. Gating — Retry ─────────────────────────────────────────────────────

  test('not connected → click Retry (mock now resolves) → selector transitions to connected', async ({ page }) => {
    // Start with reject → initial check fails
    await setupPage(page, { modelsReject: true });

    // Wait for not-connected state
    await expect(page.getByText('Not connected to the AI backend')).toBeVisible({ timeout: 10000 });

    // Now switch the mock to resolve (the flag is mutable at runtime)
    await page.evaluate(() => {
      (window as any).electron.__modelsReject = false;
    });

    // Click Retry
    await page.getByText('Retry').click();

    // The combobox should become enabled (connected)
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 10000 });

    // Hint should disappear
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);
  });

  // ── 7. Test connection (pre-save probe) ───────────────────────────────────

  test('test connection with failing mock → error shown', async ({ page }) => {
    // Mock testConnection fails from the start
    await setupPage(page, { testConnectionOk: false });

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Click Test connection
    await page.getByRole('button', { name: 'Test connection' }).click();

    // An error alert or snackbar should appear (both the inline Alert and
    // the Snackbar show the same message — use .first() to avoid strict-mode
    // violation on the duplicate text).
    await expect(
      page.getByText(/AI endpoint is not reachable/i).first()
    ).toBeVisible({ timeout: 5000 });
  });

  test('test connection with passing mock → success shown', async ({ page }) => {
    // Default mock passes
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Default mock passes — click Test connection
    await page.getByRole('button', { name: 'Test connection' }).click();

    // Success snackbar
    await expect(
      page.getByText(/Connected/i)
    ).toBeVisible({ timeout: 5000 });
  });
});

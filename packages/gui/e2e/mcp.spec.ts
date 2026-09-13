import { test, expect } from '@playwright/test';

/**
 * E2E spec — MCP server management UI (mock window.electron).
 *
 * Verifies the full add / list / toggle / delete / validation / error
 * surface of the MCP settings section through an injected
 * window.electron mock (no real MCP processes involved):
 *
 *  1. Add stdio server → appears in list with name + "stdio" badge
 *  2. Add http server → appears in list with name + "http" badge
 *  3. Delete server → removed from list (empty state)
 *  4. Toggle enabled → switch flips, mcpSetEnabled called with new state
 *  5. Add with empty name → validation error, not added
 *  6. Add stdio with empty command → validation error
 *  7. Empty list → "No MCP servers configured"
 *  8. Add rejected by IPC → error snackbar
 *  9. Dialog type toggle switches Command ↔ URL fields
 */

/**
 * Configurable mock electron script.
 *
 * Settable via the flag snippet (appended per-test after this script):
 *  __mcpServers   — initial server list
 *  __mcpStatus    — initial status list
 *  __mcpAddError  — when non-null, mcpAdd rejects with this message
 *
 * Observable from tests via page.evaluate:
 *  __setEnabledCalls — [{ id, enabled }] recorded by mcpSetEnabled
 *  __mcpServers.length — current list size
 */
const MOCK_ELECTRON_SCRIPT = `
window.electron = {
  _sessions: [],
  _messages: {},
  _streamingCallbacks: [],
  _doneCallbacks: [],
  _errorCallbacks: [],
  _thinkingCallbacks: [],
  _thinkingDoneCallbacks: [],
  _modelLoadedCallbacks: [],
  _modelUnloadedCallbacks: [],
  _toolCallCallbacks: [],
  _toolResultCallbacks: [],

  __mcpServers: [],
  __mcpStatus: [],
  __mcpAddError: null,
  __setEnabledCalls: [],

  // ── Sessions (minimal — app boots with an empty history) ──
  createSession(name, model, systemPrompt) {
    const session = {
      id: 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name, model: model || '', systemPrompt: systemPrompt || '',
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    this._sessions.push(session);
    this._messages[session.id] = [];
    return Promise.resolve(session);
  },
  deleteSession(id) {
    this._sessions = this._sessions.filter(s => s.id !== id);
    return Promise.resolve();
  },
  renameSession(id, name) {
    const s = this._sessions.find(x => x.id === id);
    if (s) { s.name = name; s.updatedAt = Date.now(); }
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
  generateTitle() { return Promise.resolve(''); },
  switchModel() { return Promise.resolve(); },

  // ── Streaming (registered on mount; never fired by these tests) ──
  streamMessage() { return Promise.resolve(); },
  abortStream() { return Promise.resolve(); },
  onStreamChunk(cb) { this._streamingCallbacks.push(cb); return () => { this._streamingCallbacks = this._streamingCallbacks.filter(c => c !== cb); }; },
  onStreamDone(cb) { this._doneCallbacks.push(cb); return () => { this._doneCallbacks = this._doneCallbacks.filter(c => c !== cb); }; },
  onStreamError(cb) { this._errorCallbacks.push(cb); return () => { this._errorCallbacks = this._errorCallbacks.filter(c => c !== cb); }; },
  onStreamThinking(cb) { this._thinkingCallbacks.push(cb); return () => { this._thinkingCallbacks = this._thinkingCallbacks.filter(c => c !== cb); }; },
  onStreamThinkingDone(cb) { this._thinkingDoneCallbacks.push(cb); return () => { this._thinkingDoneCallbacks = this._thinkingDoneCallbacks.filter(c => c !== cb); }; },
  onModelLoaded(cb) { this._modelLoadedCallbacks.push(cb); return () => { this._modelLoadedCallbacks = this._modelLoadedCallbacks.filter(c => c !== cb); }; },
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelUnloadedCallbacks.filter(c => c !== cb); }; },
  onStreamToolCall(cb) { this._toolCallCallbacks.push(cb); return () => { this._toolCallCallbacks = this._toolCallCallbacks.filter(c => c !== cb); }; },
  onStreamToolResult(cb) { this._toolResultCallbacks.push(cb); return () => { this._toolResultCallbacks = this._toolResultCallbacks.filter(c => c !== cb); }; },

  // ── Model / connection (boot path) ──
  getAvailableModels() { return Promise.resolve([]); },
  testConnection() { return Promise.resolve({ ok: false, error: 'mock — no backend' }); },

  // ── MCP ──
  mcpList() {
    return Promise.resolve(this.__mcpServers.map(s => ({ ...s })));
  },
  mcpStatus() {
    return Promise.resolve(this.__mcpStatus.map(s => ({ ...s })));
  },
  mcpAdd(input) {
    if (this.__mcpAddError) {
      return Promise.reject(new Error(this.__mcpAddError));
    }
    const server = {
      ...input,
      id: 'srv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.__mcpServers.push(server);
    this.__mcpStatus.push({
      serverId: server.id,
      status: 'connected',
      tools: [{ name: 'echo', description: 'mock tool', inputSchema: { type: 'object' } }],
    });
    return Promise.resolve(server);
  },
  mcpDelete(id) {
    this.__mcpServers = this.__mcpServers.filter(s => s.id !== id);
    this.__mcpStatus = this.__mcpStatus.filter(s => s.serverId !== id);
    return Promise.resolve();
  },
  mcpSetEnabled(id, enabled) {
    this.__setEnabledCalls.push({ id, enabled });
    const s = this.__mcpServers.find(x => x.id === id);
    if (s) s.enabled = enabled;
    return Promise.resolve();
  },
  mcpConnect(id) {
    const st = this.__mcpStatus.find(s => s.serverId === id);
    return Promise.resolve(st || { serverId: id, status: 'disconnected' });
  },
  mcpDisconnect(id) { return Promise.resolve(); },
};
`;

/** Seed a deterministic server + status pair. */
const SEED_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'connected',
  tools: [{ name: 'echo', description: 'seed tool', inputSchema: { type: 'object' } }],
});
`;

/** Reject every mcpAdd with the given message. */
const ADD_ERROR_SNIPPET = (message: string) => `
window.electron.__mcpAddError = ${JSON.stringify(message)};
`;

test.describe('MCP server management (mock)', () => {
  async function setupPage(
    page: import('@playwright/test').Page,
    opts?: { seed?: boolean; addError?: string },
  ) {
    let snippet = '';
    if (opts?.seed) snippet += SEED_SNIPPET;
    if (opts?.addError) snippet += ADD_ERROR_SNIPPET(opts.addError);
    await page.addInitScript(MOCK_ELECTRON_SCRIPT + snippet);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
  }

  /** Open Settings dialog → MCP Servers section is visible. */
  async function openMcpSection(page: import('@playwright/test').Page) {
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText('MCP Servers', { exact: true })).toBeVisible({ timeout: 5000 });
  }

  test('empty list → "No MCP servers configured" visible', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);
    await expect(page.getByText('No MCP servers configured')).toBeVisible();
  });

  test('add stdio server → appears in list with name + stdio badge', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    await page.getByLabel('Name').fill('Echo Stdio');
    await page.getByLabel('Command').fill('node echo.js --port 9000');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Echo Stdio')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('stdio', { exact: true })).toBeVisible();
  });

  test('add http server → appears in list with name + http badge', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    // Switch transport to http
    await page.getByRole('combobox', { name: /Transport/ }).click();
    await page.getByRole('option', { name: 'http(s)' }).click();

    await page.getByLabel('Name').fill('Remote Http');
    await page.getByLabel('URL').fill('http://localhost:9001/mcp');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Remote Http')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('http', { exact: true })).toBeVisible();
  });

  test('delete server → removed from list (empty state)', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Delete Seeded' }).click();

    await expect(page.getByText('No MCP servers configured')).toBeVisible({ timeout: 5000 });
    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  test('toggle enabled → switch flips and mcpSetEnabled called with new state', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);

    const checkbox = page.getByRole('checkbox');
    await expect(checkbox).toBeChecked();

    await checkbox.click();

    // Store reloads after the toggle — the switch reflects the new state
    await expect(checkbox).not.toBeChecked({ timeout: 5000 });
    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __setEnabledCalls: Array<{ id: string; enabled: boolean }> } }).electron.__setEnabledCalls,
    );
    expect(calls).toEqual([{ id: 'srv-seed-1', enabled: false }]);
  });

  test('add with empty name → validation error, server not added', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Command').fill('node x.js');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Name is required')).toBeVisible();
    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  test('add stdio with empty command → validation error', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('No Command');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Command is required')).toBeVisible();
    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  test('add rejected by IPC → error snackbar shown', async ({ page }) => {
    await setupPage(page, { addError: 'Duplicate server name' });
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('Dup');
    await page.getByLabel('Command').fill('node dup.js');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Duplicate server name')).toBeVisible({ timeout: 5000 });
  });

  test('dialog type toggle switches between Command and URL fields', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    // stdio by default
    await expect(page.getByLabel('Command')).toBeVisible();
    await expect(page.getByLabel('URL')).toHaveCount(0);

    await page.getByRole('combobox', { name: /Transport/ }).click();
    await page.getByRole('option', { name: 'http(s)' }).click();

    await expect(page.getByLabel('URL')).toBeVisible();
    await expect(page.getByLabel('Command')).toHaveCount(0);
  });
});

import { test, expect } from '@playwright/test';

/**
 * E2E spec — MCP server management UI (mock window.electron).
 *
 * Verifies the full add / list / edit / toggle / delete / validation / error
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
 * 10. Edit server → prefilled dialog, mcpUpdate called, row renamed
 * 11. Stuck yellow (connecting) → green without user action (settle-poll)
 * 12. Error state → visible error caption + Retry → reconnect path
 * 13. Edit rejected by IPC → dialog stays open + error snackbar
 */

/**
 * Configurable mock electron script.
 *
 * Settable via the flag snippet (appended per-test after this script):
 *  __mcpServers    — initial server list
 *  __mcpStatus     — initial status list
 *  __mcpAddError   — when non-null, mcpAdd rejects with this message
 *  __mcpUpdateError — when non-null, mcpUpdate rejects with this message
 *
 * Observable from tests via page.evaluate:
 *  __setEnabledCalls — [{ id, enabled }] recorded by mcpSetEnabled
 *  __mcpUpdateCalls  — [{ id, input }] recorded by mcpUpdate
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
  __mcpUpdateError: null,
  __mcpUpdateCalls: [],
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
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelLoadedCallbacks.filter(c => c !== cb); }; },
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
  mcpUpdate(id, input) {
    if (this.__mcpUpdateError) return Promise.reject(new Error(this.__mcpUpdateError));
    this.__mcpUpdateCalls.push({ id, input: { ...input } });
    const s = this.__mcpServers.find(x => x.id === id);
    if (s) Object.assign(s, input, { updatedAt: Date.now() });
    const st = this.__mcpStatus.find(x => x.serverId === id);
    if (st) { st.status = 'connecting'; delete st.tools; delete st.error; }
    else this.__mcpStatus.push({ serverId: id, status: 'connecting' });
    return Promise.resolve(this.__mcpServers.find(x => x.id === id) || null);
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
    if (st) { st.status = 'connecting'; delete st.tools; delete st.error; }
    else this.__mcpStatus.push({ serverId: id, status: 'connecting' });
    return Promise.resolve(st || { serverId: id, status: 'connecting' });
  },
  mcpDisconnect(id) { return Promise.resolve(); },
};
`;

/** Seed a deterministic server + status pair (connected). */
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

/** Seed the server in the stuck-yellow (connecting) state. */
const CONNECTING_SNIPPET = `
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
  status: 'connecting',
});
`;

/** Seed the server in the error state with a visible message. */
const ERROR_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: 'mcp-wrapper',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'error',
  error: 'Command not found: mcp-wrapper. Check that it is installed and available on PATH.',
});
`;

/** Reject every mcpAdd with the given message. */
const ADD_ERROR_SNIPPET = (message: string) => `
window.electron.__mcpAddError = ${JSON.stringify(message)};
`;

/** Reject every mcpUpdate with the given message. */
const UPDATE_ERROR_SNIPPET = (message: string) => `
window.electron.__mcpUpdateError = ${JSON.stringify(message)};
`;

test.describe('MCP server management (mock)', () => {
  async function setupPage(
    page: import('@playwright/test').Page,
    opts?: { seed?: boolean; addError?: string; updateError?: string; connecting?: boolean; error?: boolean },
  ) {
    let snippet = '';
    if (opts?.seed) snippet += SEED_SNIPPET;
    if (opts?.connecting) snippet += CONNECTING_SNIPPET;
    if (opts?.error) snippet += ERROR_SNIPPET;
    if (opts?.addError) snippet += ADD_ERROR_SNIPPET(opts.addError);
    if (opts?.updateError) snippet += UPDATE_ERROR_SNIPPET(opts.updateError);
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

  test('edit server → prefilled dialog, mcpUpdate called, row renamed', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Edit Seeded' }).click();
    await expect(page.getByText('Edit MCP Server')).toBeVisible({ timeout: 5000 });
    // Prefilled from the server record
    await expect(page.getByLabel('Name')).toHaveValue('Seeded');
    await expect(page.getByLabel('Command')).toHaveValue('node seeded.js');

    await page.getByLabel('Name').fill('Renamed');
    await page.getByRole('button', { name: 'Save' }).click();

    // The mock's mcpUpdate set the status to `connecting` — the row text
    // updates immediately (server reload) while the settle-poll keeps the
    // dot amber until the status settles. No user action required.
    await expect(page.getByText('Renamed')).toBeVisible({ timeout: 5000 });
    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'connecting');

    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __mcpUpdateCalls: Array<{ id: string; input: Record<string, unknown> }> } }).electron.__mcpUpdateCalls,
    );
    expect(calls).toEqual([
      {
        id: 'srv-seed-1',
        input: { name: 'Renamed', type: 'stdio', command: 'node seeded.js', url: undefined, enabled: true, headers: undefined },
      },
    ]);
  });

  test('stuck yellow (connecting) → green without user action (settle-poll)', async ({ page }) => {
    await setupPage(page, { connecting: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'connecting');

    // The backend "connects" — the store's real-timer settle-poll (1.5 s
    // interval) picks the status up on its next refresh; NO user action.
    await page.evaluate(() => {
      const st = (window as unknown as { electron: { __mcpStatus: Array<Record<string, unknown>> } }).electron.__mcpStatus[0];
      st.status = 'connected';
      st.tools = [{ name: 'echo', description: 'mock tool', inputSchema: { type: 'object' } }];
    });

    await expect(dot).toHaveAttribute('data-status', 'connected', { timeout: 10000 });
  });

  test('error state → visible error caption + Retry triggers the reconnect path', async ({ page }) => {
    await setupPage(page, { error: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    // Red dot + inline error caption (not just a hover tooltip) + Retry icon
    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'error');
    await expect(page.getByTestId('mcp-error-caption')).toContainText('Command not found: mcp-wrapper');

    await page.getByRole('button', { name: 'Retry Seeded' }).click();

    // The reconnect path: mcpConnect ran (mock set the entry to connecting).
    await expect(dot).toHaveAttribute('data-status', 'connecting', { timeout: 5000 });

    // …and it completes: the store's settle-poll turns it green.
    await page.evaluate(() => {
      const st = (window as unknown as { electron: { __mcpStatus: Array<Record<string, unknown>> } }).electron.__mcpStatus[0];
      st.status = 'connected';
      st.tools = [{ name: 'echo', description: 'mock tool', inputSchema: { type: 'object' } }];
    });
    await expect(dot).toHaveAttribute('data-status', 'connected', { timeout: 10000 });
    // Settled → the Retry icon is gone (it is only rendered in the error state).
    await expect(page.getByRole('button', { name: 'Retry Seeded' })).toHaveCount(0);
  });

  test('edit rejected by IPC → dialog stays open + error snackbar shown', async ({ page }) => {
    await setupPage(page, { seed: true, updateError: 'name already in use' });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Edit Seeded' }).click();
    await expect(page.getByText('Edit MCP Server')).toBeVisible({ timeout: 5000 });
    await page.getByLabel('Name').fill('Dup');
    await page.getByRole('button', { name: 'Save' }).click();

    // The store's updateError surfaces as a snackbar and the dialog STAYS
    // OPEN (unlike a successful edit) so the form can be fixed. (The mock
    // rejects with the raw message — the real IPC handler adds the
    // "Failed to update MCP server:" prefix.)
    await expect(page.getByText('name already in use')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Edit MCP Server')).toBeVisible();

    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __mcpUpdateCalls: unknown[] } }).electron.__mcpUpdateCalls,
    );
    expect(calls).toEqual([]);
  });
});

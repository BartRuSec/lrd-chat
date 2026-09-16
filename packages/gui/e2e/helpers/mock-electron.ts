/**
 * Shared deterministic e2e mock for `window.electron` (single source of truth
 * for every mock-profile spec).
 *
 * The mock simulates the FULL IPC bridge surface used by the renderer:
 *  – session/message CRUD, persisted to localStorage (reload/recovery tests)
 *  – deterministic canned streaming: thinking → chunks → done
 *    (`CANNED_RESPONSE`), with per-scene hooks (`__mockAiResponse`,
 *    `__deadEndpoints`) and in-flight concurrency bookkeeping
 *    (`__maxConcurrentStreams`)
 *  – every `on*` event subscription (chunk/done/error/thinking/tool-call/…)
 *  – MCP connect rules (echo fixture → connected + `echo` tool; http →
 *    connected; known runtime → stays `connecting`; bare unknown token →
 *    async "error" with the friendly ENOENT text)
 *  – model list / test-connection flags (`__models`, `__modelsReject`,
 *    `__testConnectionOk`)
 *
 * Timing: thinking at 100 ms, first chunk at 300 ms, then one char every
 * 20 ms (68-char canned response ≈ 1.7 s total). The MCP tool-loop scene
 * (user message contains `TOOL_LOOP_TRIGGER` + a connected echo server)
 * emits one tool-call round (200 ms / 400 ms) before streaming (500 ms).
 */

export const MOCK_ELECTRON_SCRIPT = `
// ── Date.now offset hook (TTL auto-resolve tests set window.__timeOffset) ──
const _originalNow = Date.now;
Date.now = function () { return _originalNow() + (window.__timeOffset || 0); };

// ── localStorage persistence (reload / recovery tests) ──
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
  // ── state ──
  _sessions: [],
  _messages: {},
  _streamIntervals: {},
  _abortedSessionIds: new Set(),
  _inFlightSessions: new Set(),
  __maxConcurrentStreams: 0,

  // ── callback registries ──
  _streamingCallbacks: [],
  _doneCallbacks: [],
  _errorCallbacks: [],
  _thinkingCallbacks: [],
  _thinkingDoneCallbacks: [],
  _modelLoadedCallbacks: [],
  _modelUnloadedCallbacks: [],
  _toolCallCallbacks: [],
  _toolResultCallbacks: [],

  // ── scene hooks (settable from specs via page.evaluate / init snippets) ──
  __timeOffset: 0,
  // Non-empty → canned response for subsequent streams (per-scene control).
  __mockAiResponse: '',
  // Endpoints that fail like a dead backend (ECONNREFUSED stream error).
  __deadEndpoints: ['http://localhost:19999/v1'],
  // Model list returned by getAvailableModels (override per spec).
  __models: [
    { id: 'model-1', name: 'Model 1', ownedBy: 'test' },
    { id: 'model-2', name: 'Model 2', ownedBy: 'test' },
  ],
  // When true, getAvailableModels rejects (not-connected gating tests).
  __modelsReject: false,
  // When false, testConnection resolves with a failure shape.
  __testConnectionOk: true,
  // Every streamMessage payload (context-window regression tests).
  __streamCalls: [],

  // ── attachment scene state (settable from specs) ──
  // What files:prepare should report back, keyed by attachment id prefix.
  // Shapes: { extractedText, extractedBy } | { localPath } | { error } | {}
  __preparedFixture: {},
  // Every files:prepare request (assert ids, flags, source paths).
  __prepareCalls: [],
  // Every addAttachment call, with the deterministic id it was given.
  __attachmentCalls: [],

  // ── MCP scene state (settable from specs) ──
  __mcpServers: [],
  __mcpStatus: [],
  __mcpAddError: null,
  __mcpUpdateError: null,
  __mcpUpdateCalls: [],
  __setEnabledCalls: [],
  __setAllowAttachmentsCalls: [],
  __mcpConnectTimers: {},

  // ── session / message CRUD (mirrors the SQLite layer) ──
  createSession(name, model, systemPrompt) {
    const session = {
      id: 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name, model, systemPrompt: systemPrompt || '',
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    this._sessions.push(session);
    this._messages[session.id] = [];
    __saveMockState();
    return Promise.resolve(session);
  },

  deleteSession(id) {
    this._sessions = this._sessions.filter((s) => s.id !== id);
    delete this._messages[id];
    // Cancel any in-flight stream for the deleted session (mirrors the
    // main-process FK delete).
    if (this._streamIntervals[id]) {
      clearInterval(this._streamIntervals[id]);
      delete this._streamIntervals[id];
    }
    this._inFlightSessions.delete(id);
    __saveMockState();
    return Promise.resolve();
  },

  renameSession(id, name) {
    const session = this._sessions.find((s) => s.id === id);
    if (session) { session.name = name; session.updatedAt = Date.now(); }
    __saveMockState();
    return Promise.resolve();
  },

  getSession(id) {
    return Promise.resolve(this._sessions.find((s) => s.id === id) || null);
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

  // ── streaming (deterministic canned response) ──
  streamMessage(sessionId, messages, apiEndpoint, temperature, maxTokens, model) {
    // Record the payload BEFORE any guard (context-window regression tests).
    if (Array.isArray(messages)) {
      this.__streamCalls.push({ sessionId, messages: messages.map((m) => ({ ...m })) });
    }
    if (this._abortedSessionIds.has(sessionId)) return;

    // Empty messages → ai:stream-error (mirrors packages/electron/src/ipc/ai.ts).
    if (!Array.isArray(messages) || messages.length === 0) {
      setTimeout(() => {
        this._errorCallbacks.forEach((cb) => cb({ sessionId, error: 'Empty messages array' }));
      }, 50);
      return;
    }

    // Dead endpoint → ECONNREFUSED-style ai:stream-error.
    if (apiEndpoint && this.__deadEndpoints.includes(apiEndpoint)) {
      setTimeout(() => {
        this._errorCallbacks.forEach((cb) => cb({ sessionId, error: 'connect ECONNREFUSED 127.0.0.1:19999' }));
      }, 100);
      return;
    }

    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
    const userContent = lastUserMsg && typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '';
    const response = this.__mockAiResponse.length > 0
      ? this.__mockAiResponse
      : 'This is a deterministic canned simulated AI response for E2E testing.';
    const chunks = response.split('');
    let i = 0;

    // Concurrency bookkeeping (truly-concurrent assertion).
    this._inFlightSessions.add(sessionId);
    if (this._inFlightSessions.size > this.__maxConcurrentStreams) {
      this.__maxConcurrentStreams = this._inFlightSessions.size;
    }

    const startStreaming = (delay) => {
      setTimeout(() => {
        if (this._abortedSessionIds.has(sessionId)) return;
        this._thinkingDoneCallbacks.forEach((cb) => cb({ sessionId }));
        this._streamIntervals[sessionId] = setInterval(() => {
          if (this._abortedSessionIds.has(sessionId)) {
            clearInterval(this._streamIntervals[sessionId]);
            delete this._streamIntervals[sessionId];
            return;
          }
          if (i < chunks.length) {
            this._streamingCallbacks.forEach((cb) => cb({ sessionId, chunk: chunks[i] }));
            i++;
          } else {
            clearInterval(this._streamIntervals[sessionId]);
            delete this._streamIntervals[sessionId];
            this._inFlightSessions.delete(sessionId);
            const done = { sessionId, content: response };
            // Echo the requested model in stream-done (mirrors the real
            // backend's SSE model field; specs may wrap onStreamDone to
            // override it).
            if (typeof model === 'string' && model.length > 0) done.model = model;
            this._doneCallbacks.forEach((cb) => cb(done));
          }
        }, 20);
      }, delay);
    };

    // Thinking phase.
    setTimeout(() => {
      if (this._abortedSessionIds.has(sessionId)) return;
      this._thinkingCallbacks.forEach((cb) => cb({ sessionId }));
    }, 100);

    // MCP tool-loop scene: the user message asks for the echo tool AND a
    // connected echo server exists → one tool round before the text stream
    // (mirrors the agentic loop in packages/electron/src/ipc/ai.ts).
    const echoStatus = this.__mcpStatus.find(
      (st) => st.status === 'connected' && Array.isArray(st.tools) && st.tools.some((t) => t.name === 'echo'),
    );
    const echoServer = echoStatus
      ? this.__mcpServers.find((s) => s.id === echoStatus.serverId)
      : null;
    if (userContent.includes('MCP-E2E-HELLO') && echoServer) {
      const callId = 'call-mock-1';
      const toolName = String(echoServer.name).replace(/[^a-zA-Z0-9_-]/g, '_') + '__echo';
      const serverName = echoServer.name;
      setTimeout(() => {
        if (this._abortedSessionIds.has(sessionId)) return;
        this._toolCallCallbacks.forEach((cb) => cb({ sessionId, callId, toolName, serverName, status: 'calling' }));
      }, 200);
      setTimeout(() => {
        if (this._abortedSessionIds.has(sessionId)) return;
        this._toolResultCallbacks.forEach((cb) => cb({ sessionId, callId, toolName, serverName, status: 'done', result: 'MCP-E2E-HELLO' }));
      }, 400);
      startStreaming(500);
    } else {
      startStreaming(300);
    }
  },

  abortStream(sessionId) {
    // Mirrors the main process: clears only this session's stream and emits
    // NO stream-done / stream-error for it.
    this._abortedSessionIds.add(sessionId);
    if (this._streamIntervals[sessionId]) {
      clearInterval(this._streamIntervals[sessionId]);
      delete this._streamIntervals[sessionId];
    }
    this._inFlightSessions.delete(sessionId);
  },

  // ── event subscriptions (all return an unsubscribe fn) ──
  onStreamChunk(cb) { this._streamingCallbacks.push(cb); return () => { this._streamingCallbacks = this._streamingCallbacks.filter((c) => c !== cb); }; },
  onStreamDone(cb) { this._doneCallbacks.push(cb); return () => { this._doneCallbacks = this._doneCallbacks.filter((c) => c !== cb); }; },
  onStreamError(cb) { this._errorCallbacks.push(cb); return () => { this._errorCallbacks = this._errorCallbacks.filter((c) => c !== cb); }; },
  onStreamThinking(cb) { this._thinkingCallbacks.push(cb); return () => { this._thinkingCallbacks = this._thinkingCallbacks.filter((c) => c !== cb); }; },
  onStreamThinkingDone(cb) { this._thinkingDoneCallbacks.push(cb); return () => { this._thinkingDoneCallbacks = this._thinkingDoneCallbacks.filter((c) => c !== cb); }; },
  onStreamToolCall(cb) { this._toolCallCallbacks.push(cb); return () => { this._toolCallCallbacks = this._toolCallCallbacks.filter((c) => c !== cb); }; },
  onStreamToolResult(cb) { this._toolResultCallbacks.push(cb); return () => { this._toolResultCallbacks = this._toolResultCallbacks.filter((c) => c !== cb); }; },
  onModelLoaded(cb) { this._modelLoadedCallbacks.push(cb); return () => { this._modelLoadedCallbacks = this._modelLoadedCallbacks.filter((c) => c !== cb); }; },
  onModelUnloaded(cb) { this._modelUnloadedCallbacks.push(cb); return () => { this._modelUnloadedCallbacks = this._modelUnloadedCallbacks.filter((c) => c !== cb); }; },

  // ── MCP (Model Context Protocol) ──
  // Connect rule deciding how a server record settles in the mock:
  //  – http servers → connected
  //  – stdio command containing the echo fixture path → connected + echo tool
  //  – absolute-path command → connected (it "runs")
  //  – known runtime first token (node/npx/…) → stays "connecting" (settles
  //    only via a manual flip — the GUI settle-poll contract)
  //  – bare unknown token → async "error" with the friendly ENOENT text
  __mcpConnectRule(server) {
    if (server.type === 'http') return { kind: 'connected', tools: undefined };
    const cmd = server.command || '';
    if (cmd.includes('mcp-echo-server.mjs')) {
      return { kind: 'connected', tools: [{ name: 'echo', description: 'Echoes its input', inputSchema: { type: 'object' } }] };
    }
    const first = cmd.split(/\\s+/)[0] || '';
    if (first.includes('/')) return { kind: 'connected', tools: undefined };
    if (/^(node|npx|deno|bun|python3?|uv)$/.test(first)) return { kind: 'connecting' };
    return { kind: 'error', token: first };
  },

  __mcpApplyConnect(server, settleMs) {
    let st = this.__mcpStatus.find((x) => x.serverId === server.id);
    if (!st) { st = { serverId: server.id, status: 'connecting' }; this.__mcpStatus.push(st); }
    const rule = this.__mcpConnectRule(server);
    if (rule.kind === 'connected') {
      st.status = 'connected';
      delete st.error;
      if (rule.tools) st.tools = rule.tools; else delete st.tools;
      return Promise.resolve({ ...st });
    }
    if (rule.kind === 'connecting') {
      st.status = 'connecting';
      delete st.error;
      delete st.tools;
      return Promise.resolve({ ...st });
    }
    // Async ENOENT-style error (mirrors describeMcpConnectError).
    st.status = 'connecting';
    delete st.error;
    delete st.tools;
    return new Promise((resolve) => {
      if (this.__mcpConnectTimers[server.id]) clearTimeout(this.__mcpConnectTimers[server.id]);
      this.__mcpConnectTimers[server.id] = setTimeout(() => {
        delete this.__mcpConnectTimers[server.id];
        // Guard: never clobber an entry a test manually settled meanwhile.
        if (st.status === 'connecting') {
          st.status = 'error';
          st.error = 'Command not found: ' + rule.token + '. Check that it is installed and available on PATH.';
        }
        resolve({ ...st });
      }, settleMs || 500);
    });
  },

  mcpList() {
    return Promise.resolve(this.__mcpServers.map((s) => ({ ...s })));
  },
  mcpStatus() {
    return Promise.resolve(this.__mcpStatus.map((s) => ({ ...s })));
  },
  mcpAdd(input) {
    if (this.__mcpAddError) return Promise.reject(new Error(this.__mcpAddError));
    const server = {
      ...input,
      id: 'srv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.__mcpServers.push(server);
    this.__mcpApplyConnect(server); // fire-and-forget (mirrors the main handler)
    return Promise.resolve({ ...server });
  },
  mcpUpdate(id, input) {
    if (this.__mcpUpdateError) return Promise.reject(new Error(this.__mcpUpdateError));
    const s = this.__mcpServers.find((x) => x.id === id);
    if (!s) return Promise.reject(new Error('MCP server not found: ' + id));
    this.__mcpUpdateCalls.push({ id, input: { ...input } });
    Object.assign(s, input, { updatedAt: Date.now() });
    if (input.enabled === false) {
      // Disable → disconnect (final state, no reconnect).
      let st = this.__mcpStatus.find((x) => x.serverId === id);
      if (st) { st.status = 'disconnected'; delete st.error; delete st.tools; }
      else this.__mcpStatus.push({ serverId: id, status: 'disconnected' });
    } else {
      this.__mcpApplyConnect(s, 200); // fire-and-forget reconnect (mirrors the main handler)
    }
    return Promise.resolve({ ...s });
  },
  mcpDelete(id) {
    this.__mcpServers = this.__mcpServers.filter((s) => s.id !== id);
    this.__mcpStatus = this.__mcpStatus.filter((s) => s.serverId !== id);
    if (this.__mcpConnectTimers[id]) {
      clearTimeout(this.__mcpConnectTimers[id]);
      delete this.__mcpConnectTimers[id];
    }
    return Promise.resolve();
  },
  mcpSetAllowAttachments(id, allow) {
    this.__setAllowAttachmentsCalls.push({ id, allow });
    return Promise.resolve();
  },
  mcpSetEnabled(id, enabled) {
    this.__setEnabledCalls.push({ id, enabled });
    const s = this.__mcpServers.find((x) => x.id === id);
    if (s) { s.enabled = enabled; s.updatedAt = Date.now(); }
    return Promise.resolve();
  },
  mcpConnect(id) {
    const s = this.__mcpServers.find((x) => x.id === id);
    if (!s) return Promise.reject(new Error('MCP server not found: ' + id));
    return this.__mcpApplyConnect(s, 500);
  },
  mcpDisconnect(id) {
    const st = this.__mcpStatus.find((x) => x.serverId === id);
    if (st) { st.status = 'disconnected'; delete st.error; delete st.tools; }
    return Promise.resolve();
  },

  // ── model list / connection probe ──
  getAvailableModels(apiEndpoint, apiKey, apiType) {
    if (this.__modelsReject) return Promise.reject(new Error('Connection refused'));
    return Promise.resolve(this.__models.map((m) => ({ ...m })));
  },
  testConnection(apiEndpoint, apiKey, apiType) {
    if (this.__testConnectionOk) {
      return Promise.resolve({
        ok: true,
        compatible: true,
        isOpenAICompatible: true,
        supportsModelManagement: true,
        models: this.__models.map((m) => ({ ...m })),
      });
    }
    return Promise.resolve({
      ok: false,
      errorKind: 'unreachable',
      message: 'Connection refused',
    });
  },
  generateTitle(options) {
    // Deterministic title for E2E assertions.
    return Promise.resolve('AI: ' + String(options.userMessage).slice(0, 24));
  },

  // ── attachments / API key ──
  addAttachment(messageId, file) {
    const id = 'att-' + (this.__attachmentCalls.length + 1);
    this.__attachmentCalls.push({ id, messageId, name: file.name, mimeType: file.mimeType });
    return Promise.resolve({
      id,
      messageId,
      filename: file.name,
      mimeType: file.mimeType,
      size: file.data.byteLength,
    });
  },
  getFile() { return Promise.resolve({ data: new Uint8Array(), mime: '' }); },
  prepareAttachments(req) {
    this.__prepareCalls.push(JSON.parse(JSON.stringify(req)));
    return Promise.resolve(
      req.ids.map((id) => ({ id, ...(this.__preparedFixture[id] ?? this.__preparedFixture['*'] ?? {}) })),
    );
  },
  getPathForFile(file) { return '/fixtures/' + file.name; },
  onStreamArtifact() { return () => {}; },
  saveArtifact() { return Promise.resolve(true); },
  readArtifact() { return Promise.resolve(null); },
  saveApiKey() { return Promise.resolve(); },
  loadApiKey() { return Promise.resolve(null); },

  // ── legacy LM-Studio load/unload events (kept for model-selector helpers) ──
  loadModel(apiEndpoint, model) {
    setTimeout(() => {
      this._modelLoadedCallbacks.forEach((cb) => cb({ success: true, model }));
    }, 200);
    return Promise.resolve();
  },
  unloadModel() {
    setTimeout(() => {
      this._modelUnloadedCallbacks.forEach((cb) => cb({ success: true }));
    }, 100);
    return Promise.resolve();
  },
};

// Restore persisted state (for reload tests).
__restoreMockState();
`;

/** The deterministic canned AI response every mock stream produces. */
export const CANNED_RESPONSE = 'This is a deterministic canned simulated AI response for E2E testing.';

/** Endpoint that behaves like a dead backend (nothing listens on 19999). */
export const DEAD_ENDPOINT = 'http://localhost:19999/v1';

/** Healthy in-mock endpoint for store-driven sends. */
export const DEFAULT_ENDPOINT = 'http://localhost:8000/v1';

/**
 * Tool-loop trigger: when the LAST user message contains this string AND a
 * connected echo fixture server exists, the mock emits one tool-call round
 * (onStreamToolCall → onStreamToolResult with the echoed string) before
 * streaming the canned response.
 */
export const TOOL_LOOP_TRIGGER = 'MCP-E2E-HELLO';

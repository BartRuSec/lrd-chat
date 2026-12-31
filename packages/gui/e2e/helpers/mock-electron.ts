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
 *  – the single `onStreamEvent` subscription (every kind of progress report)
 *  – MCP connect rules (echo fixture → connected + `echo` tool; http →
 *    connected; known runtime → stays `connecting`; bare unknown token →
 *    async "error" with the friendly ENOENT text)
 *  – model list / test-connection flags (`__models`, `__modelsReject`,
 *    `__testConnectionOk`)
 *  – local embeddings models + calibration (`__embedModels`, deterministic
 *    download progress, `__calibrationEligibility`, `__calibrationOutcome`)
 *  – main-process settings (`_settings`, mirrored by the renderer store;
 *    it persists across reloads with the rest of the mock state)
 *
 * Timing: thinking at 100 ms, first chunk at 300 ms, then one char every
 * 20 ms (68-char canned response ≈ 1.7 s total). The MCP tool-loop scene
 * (user message contains `TOOL_LOOP_TRIGGER` + a connected echo server)
 * emits `__toolLoopRounds` tool-call rounds (default 1 — 200 ms / 400 ms,
 * streaming at 500 ms, byte-identical to the plain scene), capped at the
 * server's per-turn `maxToolCalls` limit if it has one (0 = unlimited).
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
      categories: window.electron._categories,
      // Settings persist across reload the same way (model-selector spec
      // reloads and expects the switched model to survive).
      settings: window.electron._settings,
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
      // Startup recovery: a session whose last persisted row is a user
      // message was mid-generation when the app died, so append the stopped
      // marker. Idempotent: a re-restore sees a system last row and matches
      // nothing.
      for (const s of window.electron._sessions) {
        const msgs = window.electron._messages[s.id] || [];
        const last = msgs[msgs.length - 1];
        if (last && last.role === 'user') {
          window.electron._messages[s.id] = [
            ...msgs,
            { id: 'recovered-' + s.id, sessionId: s.id, role: 'system', content: '⏹ Generation stopped', createdAt: Date.now() },
          ];
        }
      }
      // State saved by a pre-feature mock lacks "collapsed" / "description" /
      // "autoClassifyActive" — fall back to their v12/v5 DB defaults.
      window.electron._categories = (state.categories || []).map((c) => ({
        ...c,
        collapsed: c.collapsed ?? false,
        description: c.description ?? '',
        autoClassifyActive: c.autoClassifyActive ?? false,
      }));
      if (state.settings) {
        window.electron._settings = { ...__DEFAULT_SETTINGS, ...state.settings };
        window.electron._settingsRestored = true;
      }
    }
  } catch (e) { /* ignore */ }
}
window.__clearMockState = function () {
  localStorage.removeItem(__MOCK_STATE_KEY);
  window.electron._sessions = [];
  window.electron._messages = {};
  window.electron._categories = [];
  window.electron._settings = { ...__DEFAULT_SETTINGS };
  window.electron._settingsRestored = false;
};

// Mirrors the DB writer's max_tool_calls normalization (integer >= 0, else
// the default 8). 0 = unlimited must survive — never collapse it via ||.
function __normalizeMaxToolCalls(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 8;
}

// The mock's on-disk settings (mirrors the main-process DEFAULT_SETTINGS —
// the renderer reads them via getSettings() through useSettings).
const __DEFAULT_SETTINGS = {
  apiEndpoint: 'http://localhost:8000/v1',
  systemPrompt: '',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
};

// Plain-text window of the message content around the first match (radius 40,
// ellipsis on each clipped side) — mirrors buildSnippet in
// packages/electron/src/db/ftsSearch.ts (same radius / clip semantics).
function __snippet(content, idx, qLen) {
  const radius = 40;
  const start = Math.max(0, idx - radius);
  const end = Math.min(content.length, idx + qLen + radius);
  return (start > 0 ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : '');
}

window.electron = {
  // ── state ──
  _sessions: [],
  _messages: {},
  _categories: [],
  // Main-process settings (the renderer store is a mirror of this object —
  // streamMessage reads the endpoint/model from here, not from its args).
  _settings: { ...__DEFAULT_SETTINGS },
  // True when __restoreMockState found settings in a previously saved state —
  // spec seed scripts only seed when this is false (reseed-after-reload would
  // clobber a model switched in the previous load).
  _settingsRestored: false,
  _streamIntervals: {},
  // Turn ids a Stop has aborted — per TURN, not per session, so a re-send in
  // the same session streams normally (mirrors the main process, where an
  // abort ends one turn only).
  _abortedTurnIds: new Set(),
  // Per-session accumulator the mock "main process" persists from on settle
  // (answer text, tool chips, the done event) — see __settleTurn.
  _turnAcc: {},
  _inFlightSessions: new Set(),
  __maxConcurrentStreams: 0,

  // ── callback registry ──
  // One channel, one registry: the renderer subscribes once and every kind
  // of progress report arrives as a StreamEvent in a session/turn/round
  // envelope (packages/shared/src/stream.ts).
  _streamEventCallbacks: [],
  _turnIds: {},
  _modelLoadedCallbacks: [],
  _modelUnloadedCallbacks: [],
  _dataChangedCallbacks: [],

  // ── scene hooks (settable from specs via page.evaluate / init snippets) ──
  __timeOffset: 0,
  // Non-empty → canned response for subsequent streams (per-scene control).
  __mockAiResponse: '',
  // Non-empty → the served model every done event reports (per-request model scenes).
  __doneModel: '',
  // Endpoints that fail like a dead backend (ECONNREFUSED stream error).
  __deadEndpoints: ['http://localhost:19999/v1'],
  // Model list served by the connection state / testConnection (override per spec).
  __models: [
    { id: 'model-1', name: 'Model 1', ownedBy: 'test' },
    { id: 'model-2', name: 'Model 2', ownedBy: 'test' },
  ],
  // When true, the backend reads as unreachable: disconnected, no models (not-connected gating tests).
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
  // Every mcpAdd call, with the deterministic id it was given (limit tests).
  __mcpAddCalls: [],
  // Every session:reorder id list (top-first) — drag & drop spec asserts it.
  __reorderCalls: [],
  // Every categor:reorder id list (top-first) — the category DnD spec asserts it.
  __categoryReorderCalls: [],
  __setEnabledCalls: [],
  __mcpConnectTimers: {},
  // Tool-loop scene: how many rounds to emit (default 1 — the plain scene).
  __toolLoopRounds: 1,

  // ── embeddings scene state (settable from specs) ──
  // Mirrors LOCAL_EMBEDDING_MODELS (packages/shared/src/constants.ts) — kept
  // in sync by hand, same convention as __normalizeMaxToolCalls above.
  __embedModels: [
    { id: 'Xenova/multilingual-e5-small', label: 'Multilingual — balanced (recommended)', approxSizeMb: 118, languageNote: '~100 languages', downloaded: false },
    { id: 'Xenova/multilingual-e5-base', label: 'Multilingual — higher quality', approxSizeMb: 266, languageNote: '~100 languages', downloaded: false },
    { id: 'Xenova/all-MiniLM-L6-v2', label: 'English only — fastest', approxSizeMb: 23, languageNote: 'English-optimized', downloaded: false },
  ],
  __embedDownloadProgressCallbacks: [],
  __centroidRebuildCallbacks: [],
  __calibrationEligibility: { eligible: false, qualifyingCategoryCount: 0, totalLabeledSessions: 0, perCategory: [] },
  __calibrationOutcome: { eligible: false },

  // ── session / message CRUD (mirrors the SQLite layer) ──
  createSession(name, model, systemPrompt) {
    const session = {
      id: 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name, model, systemPrompt: systemPrompt || '',
      createdAt: Date.now(), updatedAt: Date.now(),
      // Top level (mirrors the v11 DB NULL column); assignment is menu-only.
      categoryId: null,
      pinned: false,
    };
    // Top of the list — mirrors the v10 DB (sort_order = MIN - 1).
    this._sessions.unshift(session);
    this._messages[session.id] = [];
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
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
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve();
  },

  regenerateSessionTitle(id) {
    const session = this._sessions.find((s) => s.id === id);
    return Promise.resolve(session?.name ?? '');
  },

  renameSession(id, name) {
    const session = this._sessions.find((s) => s.id === id);
    if (session) { session.name = name; session.updatedAt = Date.now(); }
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve();
  },

  getSession(id) {
    // Fresh copy per fetch (mirrors the SQLite layer, which returns a new
    // object per SELECT) — in-place mutation of the internal row would defeat
    // TanStack's structural-sharing change detection on the renderer side.
    const found = this._sessions.find((s) => s.id === id);
    return Promise.resolve(found ? { ...found } : null);
  },

  getAllSessions() {
    // Array order IS the sort_order order (mirrors the v10 DB query) — the
    // updatedAt sort was dropped when ordering became user-defined. Fresh
    // copies per fetch, same reason as getSession.
    return Promise.resolve(this._sessions.map((s) => ({ ...s })));
  },

  forkSession(sourceSessionId, _anchorMessageId, _mode, newName) {
    // Minimal canned: creates the fork target session (message copying is not
    // simulated). Mirrors the real return shape — a fresh Session.
    const source = this._sessions.find((s) => s.id === sourceSessionId);
    if (!source) return Promise.reject(new Error('Session not found: ' + sourceSessionId));
    const session = {
      id: 'sess-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: newName,
      model: source.model,
      systemPrompt: source.systemPrompt,
      categoryId: source.categoryId,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this._sessions.unshift(session);
    this._messages[session.id] = [];
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve(session);
  },

  reorderSessions(orderedIds) {
    (this.__reorderCalls = this.__reorderCalls || []).push(orderedIds.slice());
    for (const id of orderedIds) {
      if (!this._sessions.some((s) => s.id === id)) throw new Error('unknown session id: ' + id);
    }
    const kept = this._sessions.filter((s) => !orderedIds.includes(s.id)); // pending stays on top
    this._sessions = kept.concat(orderedIds.map((id) => this._sessions.find((s) => s.id === id)));
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve();
  },

  // ── categories (mirrors the v11 SQLite layer) ──
  getCategories() {
    return Promise.resolve(this._categories.map((c) => ({ ...c })));
  },

  createCategory(name) {
    const category = {
      id: 'cat-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name,
      collapsed: false,
      // Mirrors the real DB layer's default (db.ts createCategory).
      description: '',
      autoClassifyActive: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    // End of the list — mirrors the v11 DB (sort_order = MAX + 1).
    this._categories.push(category);
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve({ ...category });
  },

  renameCategory(id, name) {
    const category = this._categories.find((c) => c.id === id);
    if (!category) return Promise.reject(new Error('Category not found: ' + id));
    category.name = name;
    category.updatedAt = Date.now();
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve();
  },

  deleteCategory(id, mode) {
    const category = this._categories.find((c) => c.id === id);
    if (!category) return Promise.reject(new Error('Category not found: ' + id));
    if (mode === 'with-sessions') {
      // Category AND its chats (mirrors the main-process FK delete, incl.
      // messages + in-flight stream cleanup per session).
      for (const s of this._sessions.filter((x) => x.categoryId === id)) {
        this.deleteSession(s.id);
      }
    } else {
      // 'only' — the FK ON DELETE SET NULL keeps the chats at the top level.
      for (const s of this._sessions) {
        if (s.categoryId === id) s.categoryId = null;
      }
    }
    this._categories = this._categories.filter((c) => c.id !== id);
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve();
  },

  reorderCategories(orderedIds) {
    (this.__categoryReorderCalls = this.__categoryReorderCalls || []).push(orderedIds.slice());
    for (const id of orderedIds) {
      if (!this._categories.some((c) => c.id === id)) throw new Error('unknown category id: ' + id);
    }
    const kept = this._categories.filter((c) => !orderedIds.includes(c.id));
    this._categories = kept.concat(orderedIds.map((id) => this._categories.find((c) => c.id === id)));
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve();
  },

  setCategoryCollapsed(id, collapsed) {
    const category = this._categories.find((c) => c.id === id);
    if (!category) return Promise.reject(new Error('Category not found: ' + id));
    category.collapsed = collapsed;
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve();
  },

  // Mirrors db.ts setCategoryContent (incl. the MAX_ACTIVE_CLASSIFY_CATEGORIES
  // cap) — CategoryDialog's submit awaits this after create/rename, so a
  // missing/throwing mock here leaves the dialog stuck open.
  setCategoryContent(id, content) {
    const category = this._categories.find((c) => c.id === id);
    if (!category) return Promise.reject(new Error('Category not found: ' + id));
    if (content.active) {
      const activeCount = this._categories.filter((c) => c.autoClassifyActive && c.id !== id).length;
      if (activeCount >= 100) {
        return Promise.reject(new Error('setCategoryContent: maximum of 100 auto-classify categories already reached'));
      }
    }
    category.name = content.name.trim();
    category.description = content.description.trim();
    category.autoClassifyActive = content.active;
    category.updatedAt = Date.now();
    __saveMockState();
    this.__emitDataChanged({ domain: 'categories' });
    return Promise.resolve({ ...category });
  },

  // No embeddings provider is configured in the e2e mock scenes, so
  // classification is always a no-op — mirrors the real skip path
  // (categor:classifySession with apiType !== 'openai' or no
  // embeddingsModel). the mock's __postTurn calls this fire-and-forget after
  // every completed turn; a missing mock here would throw on every scene.
  __classifySession(_params) {
    return Promise.resolve({ outcome: 'skipped', categoryId: null });
  },

  classifyAll(_limit, _reload) {
    return Promise.resolve({ checked: 0, assigned: 0 });
  },

  // ── embeddings (local-model download/readiness + calibration) ──
  listLocalEmbeddingModels() {
    return Promise.resolve(this.__embedModels.map((m) => ({ ...m })));
  },
  downloadLocalEmbeddingModel(modelId) {
    const m = this.__embedModels.find((x) => x.id === modelId);
    return new Promise((resolve) => {
      setTimeout(() => {
        this.__embedDownloadProgressCallbacks.forEach((cb) => cb({ modelId, status: 'progress', loaded: 50, total: 100 }));
        setTimeout(() => {
          if (m) m.downloaded = true;
          this.__embedDownloadProgressCallbacks.forEach((cb) => cb({ modelId, status: 'done', loaded: 100, total: 100 }));
          resolve();
        }, 20);
      }, 20);
    });
  },
  deleteLocalEmbeddingModel(modelId) {
    const m = this.__embedModels.find((x) => x.id === modelId);
    if (m) m.downloaded = false;
    return Promise.resolve();
  },
  onEmbedDownloadProgress(cb) {
    this.__embedDownloadProgressCallbacks.push(cb);
    return () => { this.__embedDownloadProgressCallbacks = this.__embedDownloadProgressCallbacks.filter((c) => c !== cb); };
  },
  onCentroidRebuildStatus(cb) {
    this.__centroidRebuildCallbacks.push(cb);
    return () => { this.__centroidRebuildCallbacks = this.__centroidRebuildCallbacks.filter((c) => c !== cb); };
  },
  // Backend data-change push (mirrors the main process's notifyChanged —
  // broadcast to every window after a backend-owned write).
  onDataChanged(cb) {
    this._dataChangedCallbacks.push(cb);
    return () => { this._dataChangedCallbacks = this._dataChangedCallbacks.filter((c) => c !== cb); };
  },
  __emitDataChanged(payload) {
    this._dataChangedCallbacks.forEach((cb) => cb(payload));
  },
  checkCalibrationEligibility() {
    return Promise.resolve({ ...this.__calibrationEligibility });
  },
  calibrateMatching() {
    return Promise.resolve(this.__calibrationOutcome);
  },
  refreshCentroids() {
    return Promise.resolve();
  },

  setSessionCategory(sessionId, categoryId) {
    const session = this._sessions.find((s) => s.id === sessionId);
    if (!session) return Promise.reject(new Error('Session not found: ' + sessionId));
    if (categoryId !== null && !this._categories.some((c) => c.id === categoryId)) {
      return Promise.reject(new Error('Category not found: ' + categoryId));
    }
    // Assignment does NOT bump updatedAt. The session lands at the START of
    // the destination list (mirrors the DB start placement of
    // setSessionCategoryRow) — insertion order is the in-list order.
    const originalIndex = this._sessions.findIndex((s) => s.id === sessionId);
    const others = this._sessions.filter((s) => s.id !== sessionId);
    session.categoryId = categoryId;
    let insertAt = originalIndex;
    for (let i = 0; i < others.length; i++) {
      if (others[i].categoryId === categoryId) { insertAt = i; break; }
    }
    if (insertAt > others.length) insertAt = others.length;
    this._sessions = [...others.slice(0, insertAt), session, ...others.slice(insertAt)];
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve({ ...session });
  },

  setSessionPinned(sessionId, pinned) {
    const session = this._sessions.find((s) => s.id === sessionId);
    if (!session) return Promise.reject(new Error('Session not found: ' + sessionId));
    // Mirrors setSessionPinnedRow: pinning clears the category; either way the chat moves to the front.
    session.pinned = pinned;
    if (pinned) session.categoryId = null;
    this._sessions = [session, ...this._sessions.filter((s) => s.id !== sessionId)];
    __saveMockState();
    this.__emitDataChanged({ domain: 'sessions' });
    return Promise.resolve({ ...session });
  },

  // ── settings (main-process owner; the renderer reads them via useSettings) ──
  // Like the real settings:* channels, every response carries the derived
  // fields: localEmbeddingsModelReady (is the selected local model downloaded),
  // embeddingsReady (some embeddings backend is usable) and autoClassifyActive
  // (the master switch is on AND embeddings are ready) — same rules as main's
  // toSnapshot.
  __settingsSnapshot() {
    const st = this._settings;
    const m = this.__embedModels.find((x) => x.id === st.localEmbeddingsModelId);
    const localEmbeddingsModelReady = !!(m && m.downloaded);
    const embeddingsReady = st.embeddingsProvider === 'api'
      ? st.apiType === 'openai' && !!(st.embeddingsModel && st.embeddingsModel.trim())
      : localEmbeddingsModelReady;
    return {
      ...st,
      localEmbeddingsModelReady,
      embeddingsReady,
      autoClassifyActive: st.autoClassifyEnabled !== false && embeddingsReady,
    };
  },
  getSettings() {
    return Promise.resolve(this.__settingsSnapshot());
  },
  updateSettings(partial) {
    Object.assign(this._settings, partial);
    __saveMockState();
    this.__emitDataChanged({ domain: 'settings' });
    return Promise.resolve(this.__settingsSnapshot());
  },
  resetSettings() {
    this._settings = { ...__DEFAULT_SETTINGS };
    __saveMockState();
    this.__emitDataChanged({ domain: 'settings' });
    return Promise.resolve(this.__settingsSnapshot());
  },
  // Chat content search — mirrors the real contract (case-insensitive
  // substring over user/assistant message content, grouped per session).
  // Read-only; resolves in _sessions order (the GUI re-sorts the hits).
  searchSessions(query) {
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return Promise.resolve([]);
    const hits = [];
    for (const session of this._sessions) {
      const messages = this._messages[session.id] || [];
      let matchCount = 0;
      let snippet = null;
      for (const m of messages) {
        if (m.role !== 'user' && m.role !== 'assistant') continue; // system excluded
        const content = typeof m.content === 'string' ? m.content : '';
        const idx = content.toLowerCase().indexOf(q);
        if (idx === -1) continue;
        matchCount++;
        if (snippet === null) snippet = __snippet(content, idx, q.length);
      }
      if (matchCount > 0) hits.push({ sessionId: session.id, matchCount, snippet });
    }
    return Promise.resolve(hits);
  },

  getMessages(sessionId) {
    // Fresh copies on every call: the TanStack refetch after a data:changed
    // broadcast compares the result against the cached array, and returning
    // the live (mutated) array would short-circuit that comparison and leave
    // the list stale.
    return Promise.resolve(
      (this._messages[sessionId] || []).map((m) => ({
        ...m,
        attachments: m.attachments ? m.attachments.map((a) => ({ ...a })) : m.attachments,
      })),
    );
  },

  addMessage(message) {
    if (!this._messages[message.sessionId]) this._messages[message.sessionId] = [];
    const msg = { ...message, createdAt: Date.now() };
    this._messages[message.sessionId].push(msg);
    __saveMockState();
    this.__emitDataChanged({ domain: 'messages', sessionId: message.sessionId });
    return Promise.resolve(msg);
  },

  deleteMessagesFrom(sessionId, anchorMessageId) {
    const msgs = this._messages[sessionId] || [];
    const idx = msgs.findIndex((m) => m.id === anchorMessageId);
    if (idx === -1) {
      return Promise.reject(new Error('deleteMessagesFrom: anchor message ' + anchorMessageId + ' not in session ' + sessionId));
    }
    this._messages[sessionId] = msgs.slice(0, idx);
    __saveMockState();
    this.__emitDataChanged({ domain: 'messages', sessionId });
    return Promise.resolve();
  },

  // ── streaming (deterministic canned response) ──
  /** Emits one StreamEvent for a session's current turn. */
  _emit(sessionId, event, round) {
    const acc = this._turnAcc[sessionId];
    if (acc) {
      if (event.type === 'text-delta') acc.text += event.text;
      else if (event.type === 'tool-call') acc.tools.push({ callId: event.callId, toolName: event.toolName, serverName: event.serverName, status: 'calling' });
      else if (event.type === 'tool-result') {
        const tool = acc.tools.find((t) => t.callId === event.callId);
        if (tool) { tool.status = event.status; tool.result = event.result; tool.error = event.error; }
      } else if (event.type === 'done') acc.done = event;
    }
    this._emitEnvelope({ sessionId, turnId: this._turnIds[sessionId] || 'turn-0', round: round || 0, event });
  },
  _emitEnvelope(envelope) {
    this._streamEventCallbacks.forEach((cb) => cb(envelope));
  },

  /**
   * The mock "main process" settling a turn (mirrors packages/electron/src/
   * turns/): persist the assistant row + stop/fail marker, announce settled,
   * then (on success) title the session. Idempotent per turn.
   */
  __settleTurn(sessionId, turnId, status) {
    const acc = this._turnAcc[sessionId];
    if (!acc || acc.turnId !== turnId || acc.settled) return;
    acc.settled = true;
    const exists = this._sessions.some((s) => s.id === sessionId);
    if (exists) {
      const text = status === 'done' && acc.done && acc.done.content ? acc.done.content : acc.text;
      const tools = [...acc.prepared, ...acc.tools].map((t) => ({
        ...t,
        status: t.status === 'calling' ? 'error' : t.status,
        error: t.status === 'calling' ? (t.error || 'Interrupted before completion') : t.error,
      }));
      if (!this._messages[sessionId]) this._messages[sessionId] = [];
      if (text || tools.length > 0) {
        const model = status === 'done' ? (acc.done && acc.done.model) : (acc.done && acc.done.model) || this._settings.selectedModel || undefined;
        const row = { id: crypto.randomUUID(), sessionId, role: 'assistant', content: text, createdAt: Date.now() };
        if (model) row.model = model;
        if (tools.length > 0) row.toolCalls = tools;
        this._messages[sessionId].push(row);
      }
      const marker = status === 'aborted' ? '\u23F9 Generation stopped' : status === 'error' ? '\u26A0 Generation failed' : null;
      if (marker) {
        this._messages[sessionId].push({ id: crypto.randomUUID(), sessionId, role: 'system', content: marker, createdAt: Date.now() });
      }
      __saveMockState();
      this.__emitDataChanged({ domain: 'messages', sessionId });
    }
    this._emitEnvelope({ sessionId, turnId, round: 0, event: { type: 'settled', status } });
    if (status === 'done') void this.__postTurn(sessionId);
  },

  /** Mock of turns.post: title a still-"New Chat" session (classification is always a no-op here). */
  async __postTurn(sessionId) {
    const session = this._sessions.find((s) => s.id === sessionId);
    if (!session || !/^New Chat( #[0-9]+)?$/.test(session.name)) return;
    const msgs = this._messages[sessionId] || [];
    const userMsg = [...msgs].reverse().find((m) => m.role === 'user');
    const aiMsg = [...msgs].reverse().find((m) => m.role === 'assistant');
    if (!userMsg) return;
    await this.__classifySession({ sessionId, userMsg: userMsg.content, aiMsg: aiMsg ? aiMsg.content : '' });
    const title = await this.__generateTitle({ userMessage: userMsg.content, aiResponse: aiMsg ? aiMsg.content : '' });
    if (title && title !== 'New Chat') await this.renameSession(sessionId, title);
  },

  // 5-arg (turn identity + context window + per-turn reasoning override +
  // tool calls that ran while preparing attachments) — the endpoint/model
  // live in _settings, mirroring the main process.
  streamMessage(sessionId, turnId, messages, reasoningEnabled, preparedTools) {
    const apiEndpoint = this._settings.apiEndpoint;
    const model = this._settings.selectedModel || '';
    this._turnIds[sessionId] = turnId;
    this._turnAcc[sessionId] = {
      turnId,
      text: '',
      tools: [],
      prepared: Array.isArray(preparedTools) ? preparedTools.map((t) => ({ ...t })) : [],
      done: null,
      settled: false,
    };
    const aborted = () => this._abortedTurnIds.has(turnId);
    // Record the payload BEFORE any guard (context-window regression tests).
    if (Array.isArray(messages)) {
      this.__streamCalls.push({ sessionId, messages: messages.map((m) => ({ ...m })) });
    }

    // Empty messages → ai:stream-error (mirrors packages/electron/src/ai/ai.ts).
    if (!Array.isArray(messages) || messages.length === 0) {
      setTimeout(() => {
        this._emit(sessionId, { type: 'error', kind: 'empty-messages', raw: 'Empty messages array' });
        this.__settleTurn(sessionId, turnId, 'error');
      }, 50);
      return;
    }

    // Dead endpoint → ECONNREFUSED-style ai:stream-error.
    if (apiEndpoint && this.__deadEndpoints.includes(apiEndpoint)) {
      setTimeout(() => {
        this._emit(sessionId, { type: 'error', kind: 'unreachable', raw: 'connect ECONNREFUSED 127.0.0.1:19999' });
        this.__settleTurn(sessionId, turnId, 'error');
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
        if (aborted()) return;
        this._emit(sessionId, { type: 'thinking-end' });
        this._streamIntervals[sessionId] = setInterval(() => {
          if (aborted()) {
            clearInterval(this._streamIntervals[sessionId]);
            delete this._streamIntervals[sessionId];
            return;
          }
          if (i < chunks.length) {
            this._emit(sessionId, { type: 'text-delta', text: chunks[i] });
            i++;
          } else {
            clearInterval(this._streamIntervals[sessionId]);
            delete this._streamIntervals[sessionId];
            this._inFlightSessions.delete(sessionId);
            const done = { type: 'done', content: response };
            // Echo the requested model (mirrors the real backend's SSE model
            // field); a spec may pin the served model via __doneModel.
            if (this.__doneModel) done.model = this.__doneModel;
            else if (typeof model === 'string' && model.length > 0) done.model = model;
            this._emit(sessionId, done);
            this.__settleTurn(sessionId, turnId, 'done');
          }
        }, 20);
      }, delay);
    };

    // Thinking phase.
    setTimeout(() => {
      if (aborted()) return;
      this._emit(sessionId, { type: 'thinking-start' });
    }, 100);

    // MCP tool-loop scene: the user message asks for the echo tool AND a
    // connected echo server exists → one tool round before the text stream
    // (mirrors the agentic loop in packages/electron/src/ai/ai.ts).
    const echoStatus = this.__mcpStatus.find(
      (st) => st.status === 'connected' && Array.isArray(st.tools) && st.tools.some((t) => t.name === 'echo'),
    );
    const echoServer = echoStatus
      ? this.__mcpServers.find((s) => s.id === echoStatus.serverId)
      : null;
    if (userContent.includes('MCP-E2E-HELLO') && echoServer) {
      // Opt-in round multiplier (default 1 -> the plain 1-round scene). Mirrors
      // the real fix: once a server's per-turn limit (L = maxToolCalls, 0 =
      // unlimited) is reached, its tool stops being offered - there is no
      // over-limit round to simulate any more, so a requested round count
      // above L is simply capped at L, and every simulated round settles
      // done. The round-based rule is SINGLE-SERVER BY DESIGN - never
      // extend this scene to multi-server enforcement (covered by ai.test.ts).
      const requestedRounds = this.__toolLoopRounds || 1;
      const toolName = String(echoServer.name).replace(/[^a-zA-Z0-9_-]/g, '_') + '__echo';
      const serverName = echoServer.name;
      const limit = __normalizeMaxToolCalls(echoServer.maxToolCalls);
      const rounds = limit > 0 ? Math.min(requestedRounds, limit) : requestedRounds;
      for (let r = 1; r <= rounds; r++) {
        const callId = 'call-mock-' + r;
        setTimeout(() => {
          if (aborted()) return;
          this._emit(sessionId, { type: 'tool-call', callId, toolName, serverName });
        }, 200 * r);
        setTimeout(() => {
          if (aborted()) return;
          this._emit(sessionId, { type: 'tool-result', callId, toolName, serverName, status: 'done', result: 'MCP-E2E-HELLO' });
        }, 400 * r);
      }
      startStreaming(400 * rounds + 100);
    } else {
      startStreaming(300);
    }
  },

  abortStream(sessionId) {
    // Mirrors the main process: stops only this session's stream, emits NO
    // done / error for it, then persists the partial answer + stop marker and
    // answers with settled: aborted (a no-op if the turn already settled).
    const turnId = this._turnIds[sessionId];
    if (turnId) this._abortedTurnIds.add(turnId);
    if (this._streamIntervals[sessionId]) {
      clearInterval(this._streamIntervals[sessionId]);
      delete this._streamIntervals[sessionId];
    }
    this._inFlightSessions.delete(sessionId);
    if (turnId) setTimeout(() => this.__settleTurn(sessionId, turnId, 'aborted'), 0);
  },

  // ── event subscriptions (all return an unsubscribe fn) ──
  onStreamEvent(cb) {
    this._streamEventCallbacks.push(cb);
    return () => { this._streamEventCallbacks = this._streamEventCallbacks.filter((c) => c !== cb); };
  },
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
      this.__emitDataChanged({ domain: 'mcp' });
      return Promise.resolve({ ...st });
    }
    if (rule.kind === 'connecting') {
      st.status = 'connecting';
      delete st.error;
      delete st.tools;
      this.__emitDataChanged({ domain: 'mcp' });
      return Promise.resolve({ ...st });
    }
    // Async ENOENT-style error (mirrors describeMcpConnectError).
    st.status = 'connecting';
    delete st.error;
    delete st.tools;
    this.__emitDataChanged({ domain: 'mcp' });
    return new Promise((resolve) => {
      if (this.__mcpConnectTimers[server.id]) clearTimeout(this.__mcpConnectTimers[server.id]);
      this.__mcpConnectTimers[server.id] = setTimeout(() => {
        delete this.__mcpConnectTimers[server.id];
        // Guard: never clobber an entry a test manually settled meanwhile.
        if (st.status === 'connecting') {
          st.status = 'error';
          st.error = 'Command not found: ' + rule.token + '. Check that it is installed and available on PATH.';
          this.__emitDataChanged({ domain: 'mcp' });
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
    const id = 'srv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
    this.__mcpAddCalls.push({ id, input: { ...input } });
    const server = {
      ...input,
      maxToolCalls: __normalizeMaxToolCalls(input.maxToolCalls),
      id,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.__mcpServers.push(server);
    this.__mcpApplyConnect(server); // fire-and-forget (mirrors the main handler)
    this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve({ ...server });
  },
  mcpImport(contents) {
    // Minimal canned: parses an MCP JSON import ({ mcpServers: { name: cfg } })
    // and creates one server per entry, mirroring mcpAdd.
    let parsed;
    try { parsed = JSON.parse(contents); } catch { return Promise.reject(new Error('mcpImport: invalid JSON')); }
    const map = (parsed && typeof parsed.mcpServers === 'object' && parsed.mcpServers) ? parsed.mcpServers : {};
    const created = [];
    for (const [name, cfg] of Object.entries(map)) {
      const input = { ...cfg, name };
      const id = 'srv-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const server = { ...input, maxToolCalls: __normalizeMaxToolCalls(input.maxToolCalls), id, createdAt: Date.now(), updatedAt: Date.now() };
      this.__mcpServers.push(server);
      this.__mcpApplyConnect(server); // fire-and-forget (mirrors the main handler)
      created.push({ ...server });
    }
    if (created.length) this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve(created);
  },
  mcpExport() {
    // Mirrors the main-process exportServersJson: serializes the current
    // server list to the portable { mcpServers: { name: cfg } } shape.
    const map = {};
    for (const s of this.__mcpServers) {
      const cfg = { name: s.name, type: s.type };
      if (s.command) cfg.command = s.command;
      if (s.env && Object.keys(s.env).length) cfg.env = { ...s.env };
      if (s.url) cfg.url = s.url;
      if (s.apiKey) cfg.apiKey = s.apiKey;
      if (s.enabled !== undefined) cfg.enabled = s.enabled;
      if (s.maxToolCalls !== undefined) cfg.maxToolCalls = s.maxToolCalls;
      if (s.allowAttachments !== undefined) cfg.allowAttachments = s.allowAttachments;
      map[s.name] = cfg;
    }
    return Promise.resolve(JSON.stringify({ mcpServers: map }, null, 2));
  },
  mcpUpdate(id, input) {
    if (this.__mcpUpdateError) return Promise.reject(new Error(this.__mcpUpdateError));
    const s = this.__mcpServers.find((x) => x.id === id);
    if (!s) return Promise.reject(new Error('MCP server not found: ' + id));
    this.__mcpUpdateCalls.push({ id, input: { ...input } });
    // Mirrors the DB writer: the limit is (re)normalized on every update.
    Object.assign(s, input, { updatedAt: Date.now(), maxToolCalls: __normalizeMaxToolCalls(input.maxToolCalls) });
    if (input.enabled === false) {
      // Disable → disconnect (final state, no reconnect).
      let st = this.__mcpStatus.find((x) => x.serverId === id);
      if (st) { st.status = 'disconnected'; delete st.error; delete st.tools; }
      else this.__mcpStatus.push({ serverId: id, status: 'disconnected' });
    } else {
      this.__mcpApplyConnect(s, 200); // fire-and-forget reconnect (mirrors the main handler)
    }
    this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve({ ...s });
  },
  mcpReorder(orderedIds) {
    const byId = new Map(this.__mcpServers.map((s) => [s.id, s]));
    this.__mcpServers = orderedIds.flatMap((id) => (byId.has(id) ? [byId.get(id)] : []));
    this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve();
  },
  mcpDelete(id) {
    this.__mcpServers = this.__mcpServers.filter((s) => s.id !== id);
    this.__mcpStatus = this.__mcpStatus.filter((s) => s.serverId !== id);
    if (this.__mcpConnectTimers[id]) {
      clearTimeout(this.__mcpConnectTimers[id]);
      delete this.__mcpConnectTimers[id];
    }
    this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve();
  },
  mcpSetEnabled(id, enabled) {
    this.__setEnabledCalls.push({ id, enabled });
    const s = this.__mcpServers.find((x) => x.id === id);
    if (s) { s.enabled = enabled; s.updatedAt = Date.now(); }
    this.__emitDataChanged({ domain: 'mcp' });
    return Promise.resolve();
  },
  mcpConnect(id) {
    const s = this.__mcpServers.find((x) => x.id === id);
    if (!s) return Promise.reject(new Error('MCP server not found: ' + id));
    return this.__mcpApplyConnect(s, 500);
  },
  mcpListTools(id) { return this.mcpConnect(id); },
  mcpAcceptCert(id) { return this.mcpConnect(id); },
  mcpRejectCert(id) { return this.mcpSetEnabled(id, false); },
  mcpTrustCert(id) {
    const s = this.__mcpServers.find((x) => x.id === id);
    if (s) s.tlsTrust = 'pinned';
    return this.mcpConnect(id);
  },

  // ── API key expression check ──
  checkApiKeyExpression() {
    return Promise.resolve({ ok: true });
  },

  // ── model list / connection probe ──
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
  // The main process's OWNED connection state — served from the
  // __models/__modelsReject flags (a rejecting backend reads as
  // disconnected with no models).
  getConnectionState() {
    const status = this.__modelsReject ? 'disconnected' : 'connected';
    return Promise.resolve({
      status,
      models: this.__modelsReject ? [] : this.__models.map((m) => ({ ...m })),
    });
  },
  checkConnection() {
    // A fresh probe that settles on the same state (the mock never flaps) -
    // like the main process, the settled check broadcasts the models domain
    // so every mounted useConnection hook re-reads the (possibly new) state.
    const state = this.getConnectionState();
    this.__emitDataChanged({ domain: 'models' });
    return state;
  },
  __generateTitle(options) {
    // Deterministic title for E2E assertions.
    return Promise.resolve('AI: ' + String(options.userMessage).slice(0, 24));
  },

  // ── attachments / API key ──
  addAttachment(messageId, file) {
    const id = 'att-' + (this.__attachmentCalls.length + 1);
    this.__attachmentCalls.push({ id, messageId, name: file.name, mimeType: file.mimeType });
    const meta = {
      id,
      messageId,
      filename: file.name,
      mimeType: file.mimeType,
      size: file.data.byteLength,
    };
    // Persist the metadata on the message row (getMessages re-reads it) and
    // broadcast: the chips render from the refetched row, not from this
    // return value.
    for (const sessionId of Object.keys(this._messages)) {
      const msg = (this._messages[sessionId] || []).find((m) => m.id === messageId);
      if (msg) {
        msg.attachments = [...(msg.attachments || []), { ...meta }];
        __saveMockState();
        this.__emitDataChanged({ domain: 'messages', sessionId });
        break;
      }
    }
    return Promise.resolve(meta);
  },
  getFile() { return Promise.resolve({ data: new Uint8Array(), mime: '' }); },
  prepareAttachments(req) {
    this.__prepareCalls.push(JSON.parse(JSON.stringify(req)));
    return Promise.resolve(
      req.ids.map((id) => ({ id, ...(this.__preparedFixture[id] ?? this.__preparedFixture['*'] ?? {}) })),
    );
  },
  getPathForFile(file) { return '/fixtures/' + file.name; },
  saveArtifact() { return Promise.resolve(true); },
  saveTextFile(_contents, _suggestedName) { return Promise.resolve(true); },
  openTextFile() { return Promise.resolve(null); },
  readArtifact() { return Promise.resolve(null); },
  writeLog(_entry) { return void 0; },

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
 * connected echo fixture server exists, the mock emits `__toolLoopRounds`
 * tool-call rounds (default 1; tool-call → tool-result StreamEvents, the
 * echoed string per round — capped at the server's per-turn limit, if any)
 * before streaming the canned response.
 */
export const TOOL_LOOP_TRIGGER = 'MCP-E2E-HELLO';

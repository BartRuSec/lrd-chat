import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { useChatStore, autoResolveIndicators } from './chatStore';
import { expandCategoryIfCollapsed } from '../hooks/useCategories';
import { useSessionStore } from './sessionStore';
import { useUiStore } from './uiStore';
import type { Session, Message, PendingResponseEntry, FileData, PrepareAttachmentsRequest, AttachmentMeta } from '../types';
import type { GenerationErrorKind, StreamEnvelope, StreamEvent } from '@lrd-chat/shared/stream';
import { answerText, createTurn, isTurnActive, toolBlocks, type TurnState } from '@lrd-chat/shared/turn';
import { STOPPED_MARKER } from '@lrd-chat/shared/constants';
import { setEventsChannel } from '../test/eventsChannel';
import { queryClient } from '../utils/queryClient';
import { messagesQueryKey } from '../hooks/useMessages';

// In-memory message store backing the backend db fns — mirrors the
// real backend's per-session message semantics (append, truncate-from).
const mockDb = vi.hoisted(() => {
  const store: Map<string, Message[]> = new Map();
  // The main process's cached connection state — `sendMessage` reads the
  // model list from here (a cheap read, never a fresh probe).
  const connectionState = {
    status: 'connected' as const,
    models: [] as Array<{ id: string; name: string; ownedBy: string; maxContextTokens?: number }>,
  };
  return {
    connectionState,
    getConnectionState: vi.fn((): Promise<{ status: string; models: Array<{ id: string; name: string; ownedBy: string; maxContextTokens?: number }> }> =>
      Promise.resolve({ status: connectionState.status, models: connectionState.models }),
    ),
    // Backend-owned session list — deferred creation numbers off this and the
    // post-persist "still there?" check reads a single row from it. The
    // accessors read the LIVE `sessions` property (not a captured array) so a
    // test can reassign `mockDb.sessions = [...]` and the read follows.
    sessions: [] as Session[],
    getAllSessions: vi.fn((): Promise<Session[]> => Promise.resolve([...mockDb.sessions])),
    createSession: vi.fn((name: string, model: string, systemPrompt?: string): Promise<Session> => {
      const created: Session = {
        id: crypto.randomUUID(), name, model, systemPrompt: systemPrompt ?? '',
        categoryId: null, pinned: false, createdAt: 1, updatedAt: 1,
      };
      mockDb.sessions.push(created);
      return Promise.resolve(created);
    }),
    getSession: vi.fn((id: string): Promise<Session | null> =>
      Promise.resolve(
        mockDb.sessions.find((x) => x.id === id) ??
          ({ id, name: 'Session', model: '', systemPrompt: '', categoryId: null, pinned: false, createdAt: 1, updatedAt: 1 }),
      )),
    getMessages: vi.fn((sessionId: string): Promise<Message[]> => Promise.resolve([...(store.get(sessionId) || [])])),
    addMessage: vi.fn((msg: Omit<Message, 'createdAt'>): Promise<Message> => {
      const complete: Message = { ...msg, createdAt: Date.now() };
      const arr = store.get(msg.sessionId) || [];
      arr.push(complete);
      store.set(msg.sessionId, arr);
      return Promise.resolve(complete);
    }),
    addAttachment: vi.fn((messageId: string, file: { name: string; mimeType: string; data: Uint8Array }): Promise<AttachmentMeta> =>
      Promise.resolve({
        id: `att-${messageId}-${file.name}`,
        messageId,
        filename: file.name,
        mimeType: file.mimeType,
        size: file.data.length,
      }),
    ),
    getFile: vi.fn((): Promise<{ data: Uint8Array; mime: string }> => Promise.resolve(null as unknown as { data: Uint8Array; mime: string })),
    renameSession: vi.fn((): Promise<void> => Promise.resolve()),
    classifySession: vi.fn((): Promise<{ outcome: 'skipped'; categoryId: null }> => Promise.resolve({ outcome: 'skipped', categoryId: null })),
    deleteMessagesFrom: vi.fn((sessionId: string, anchorMessageId: string): Promise<void> => {
      const arr = store.get(sessionId) || [];
      const index = arr.findIndex((m) => m.id === anchorMessageId);
      if (index !== -1) store.set(sessionId, arr.slice(0, index));
      return Promise.resolve();
    }),
    reset: () => {
      store.clear();
      mockDb.sessions.length = 0;
      // clearAllMocks does NOT reset implementations, so restore the session
      // accessors' defaults — a prior test (e.g. the "deleted while
      // persisting" bail) may have pinned getSession to a persistent value.
      mockDb.getAllSessions.mockImplementation((): Promise<Session[]> => Promise.resolve([...mockDb.sessions]));
      mockDb.createSession.mockImplementation((name: string, model: string, systemPrompt?: string): Promise<Session> => {
        const created: Session = {
          id: crypto.randomUUID(), name, model, systemPrompt: systemPrompt ?? '',
          categoryId: null, pinned: false, createdAt: 1, updatedAt: 1,
        };
        mockDb.sessions.push(created);
        return Promise.resolve(created);
      });
      mockDb.getSession.mockImplementation((id: string): Promise<Session | null> =>
        Promise.resolve(
          mockDb.sessions.find((x) => x.id === id) ??
            ({ id, name: 'Session', model: '', systemPrompt: '', categoryId: null, pinned: false, createdAt: 1, updatedAt: 1 }),
        ));
    },
  };
});

setEventsChannel(mockDb);

vi.mock('./sessionStore', () => {
  // Navigation-only store (Phase 4): no session list, no CRUD — the list is
  // backend-owned. `finalizeTurn`'s promote path uses both `getState()` and
  // `setState()`, so the double supports both.
  const sessionState: {
    activeSessionId: string | null;
    pendingSessionId: string | null;
    switchSession: Mock;
    setPendingSessionId: Mock;
    promotePendingToActive: Mock;
  } = {
    activeSessionId: 'test-session',
    pendingSessionId: null,
    switchSession: vi.fn(),
    setPendingSessionId: vi.fn(),
    promotePendingToActive: vi.fn(),
  };
  return {
    useSessionStore: {
      getState: () => sessionState,
      setState: (partial: Partial<typeof sessionState>) => Object.assign(sessionState, partial),
    },
  };
});

vi.mock('../hooks/useCategories', () => {
  const expandCategoryIfCollapsed: Mock = vi.fn();
  return {
    expandCategoryIfCollapsed,
    useCategoryStore: {
      getState: () => ({ expandCategoryIfCollapsed }),
    },
  };
});

// One mutable bag stands in for the main-process settings (fetchSettings).
const settingsState = vi.hoisted(() => ({
  apiEndpoint: 'http://localhost:1234/v1',
  apiKey: '',
  systemPrompt: 'You are helpful',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
}));

vi.mock('../hooks/useSettings', () => ({
  fetchSettings: vi.fn(async () => settingsState),
}));

// ── Test helpers ──────────────────────────────────────────────────────────────

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const makeSession = (id: string, name: string): Session => ({
  id,
  name,
  model: '',
  systemPrompt: '',
  categoryId: null,
  pinned: false,
  createdAt: 1,
  updatedAt: 1,
});

const mockedSessionState = (): {
  activeSessionId: string | null;
  pendingSessionId: string | null;
  switchSession: Mock;
  setPendingSessionId: Mock;
  promotePendingToActive: Mock;
} => useSessionStore.getState() as unknown as ReturnType<typeof mockedSessionState>;

const mockedSettings = (): {
  apiEndpoint: string;
  apiKey: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  selectedModel: string;
  apiType: string;
} => settingsState;

/**
 * Stream harness — deterministic per-session event driving.
 *
 * The renderer no longer subscribes per send: one app-level subscription
 * forwards every envelope to `applyStreamEvent`. Tests therefore emit
 * envelopes directly, tagged with the turnId the store handed to
 * `streamMessage` for that session.
 */
const createStreamMock = () => {
  const eventCbs: Array<(e: StreamEnvelope) => void> = [];

  const channel = {
    ...mockDb,
    streamMessage: vi.fn(),
    prepareAttachments: vi.fn(async (req: PrepareAttachmentsRequest) => req.ids.map((id) => ({ id }))),
    getPathForFile: vi.fn(() => '/Users/b/Downloads/from-picker'),
    abortStream: vi.fn(),
    onStreamEvent: (cb: (e: StreamEnvelope) => void) => {
      eventCbs.push(cb);
      return vi.fn();
    },
  };

  setEventsChannel(channel);

  /** The turn the store opened for this session, from its streamMessage call. */
  const turnIdFor = (sessionId: string): string => {
    const call = [...channel.streamMessage.mock.calls].reverse().find((c) => c[0] === sessionId);
    return (call?.[1] as string) ?? 'unknown-turn';
  };

  const emit = (sessionId: string, event: StreamEvent, round = 0): void => {
    const envelope: StreamEnvelope = { sessionId, turnId: turnIdFor(sessionId), round, event };
    useChatStore.getState().applyStreamEvent(envelope);
    eventCbs.forEach((cb) => cb(envelope));
  };

  return {
    channel,
    emit,
    turnIdFor,
    fireChunk: (sessionId: string, chunk: string, round = 0) => emit(sessionId, { type: 'text-delta', text: chunk }, round),
    /**
     * `done`/`error` are followed by `settled`, exactly as the main process
     * sends them (after persisting) — the renderer only reacts to `settled`.
     */
    fireDone: (sessionId: string, content: string, model?: string) => {
      emit(sessionId, { type: 'done', content, model });
      emit(sessionId, { type: 'settled', status: 'done' });
    },
    fireError: (sessionId: string, kind: GenerationErrorKind = 'other', status?: number) => {
      emit(sessionId, { type: 'error', kind, status, raw: 'raw backend text' });
      emit(sessionId, { type: 'settled', status: 'error' });
    },
    /** The main process's answer to a Stop (it persisted the partial + marker). */
    fireAbortSettled: (sessionId: string) => emit(sessionId, { type: 'settled', status: 'aborted' }),
    fireToolCall: (sessionId: string, d: { callId: string; toolName: string; serverName: string }, round = 0) =>
      emit(sessionId, { type: 'tool-call', ...d }, round),
    fireToolResult: (
      sessionId: string,
      d: { callId: string; toolName: string; serverName: string; status: 'done' | 'error'; result?: string; error?: string },
      round = 0,
    ) => emit(sessionId, { type: 'tool-result', ...d }, round),
  };
};

/** A session's open turn, or undefined when nothing is in flight. */
const turnOf = (sessionId: string): TurnState | undefined => useChatStore.getState().turns.get(sessionId);

/** The same, for assertions that only make sense while a turn IS open. */
const requireTurn = (sessionId: string): TurnState => {
  const turn = turnOf(sessionId);
  if (!turn) throw new Error(`no open turn for ${sessionId}`);
  return turn;
};

const assistantCalls = () =>
  vi.mocked(mockDb.addMessage).mock.calls.filter((c) => c[0].role === 'assistant').map((c) => c[0]);
const systemCalls = () =>
  vi.mocked(mockDb.addMessage).mock.calls.filter((c) => c[0].role === 'system').map((c) => c[0]);

// ── Tests ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.reset();
  const ss = mockedSessionState();
  ss.activeSessionId = 'test-session';
  ss.pendingSessionId = null;
  const settings = mockedSettings();
  settings.selectedModel = '';
  mockDb.connectionState.status = 'connected';
  mockDb.connectionState.models = [];
  useChatStore.setState({
    turns: new Map(),
    pendingResponses: new Map(),
    composerDraft: null,
  });
  // The query cache is a module singleton (shared with the app, not per-test)
  // — a settled turn's finalize read (staleTime 0 fetchQuery) leaves rows
  // behind, and stale rows would leak into later tests' fallback-message
  // reads.
  queryClient.clear();
  useUiStore.setState({ toasts: [] });
});

describe('Chat Store — state defaults', () => {
  it('turns defaults to an empty Map', () => {
    expect(useChatStore.getState().turns).toBeInstanceOf(Map);
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('pendingResponses defaults to an empty Map', () => {
    expect(useChatStore.getState().pendingResponses).toBeInstanceOf(Map);
    expect(useChatStore.getState().pendingResponses.size).toBe(0);
  });

});

describe('Chat Store — sendMessage', () => {
  it('persists the user message and opens a turn for the session', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello there');

    const turn = turnOf('test-session');
    expect(turn).toBeDefined();
    expect(turn?.sessionId).toBe('test-session');
    expect(turn?.status).toBe('pending');
    expect(typeof turn?.startedAt).toBe('number');

    // User message persisted BEFORE the stream starts (D-7 invariant)
    const userCall = vi.mocked(mockDb.addMessage).mock.calls.find((c) => c[0].role === 'user');
    expect(userCall?.[0]).toMatchObject({ sessionId: 'test-session', role: 'user', content: 'Hello there' });

    // Stream fired with the session's own endpoint (F-06 payload) + context window
    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello there' },
      ],
      undefined,
      undefined,
    );
    h.fireDone('test-session', 'Hi!');
    await flush();
  });

  it('forwards an explicit reasoningEnabled through to electron.streamMessage', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello there', undefined, false);

    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello there' },
      ],
      false,
      undefined,
    );
    h.fireDone('test-session', 'Hi!');
    await flush();
  });

  it('completes on settled — turn closed, and the renderer writes nothing', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Hello');
    h.fireChunk('test-session', ' back');
    expect(answerText(requireTurn('test-session'))).toBe('Hello back');

    h.fireDone('test-session', 'Hello back');
    await flush();

    expect(useChatStore.getState().turns.size).toBe(0);

    // The main process persists the outcome — the renderer only wrote the user row.
    expect(assistantCalls()).toHaveLength(0);
    expect(systemCalls()).toHaveLength(0);
  });

  it('keeps the bubble until the main process says the turn settled', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.emit('test-session', { type: 'done', content: 'Hi' });
    await flush();
    // done alone does not settle: the rows are not necessarily persisted yet.
    expect(turnOf('test-session')?.status).toBe('done');

    h.emit('test-session', { type: 'settled', status: 'done' });
    await flush();
    expect(turnOf('test-session')).toBeUndefined();
  });

  it('hands the tool calls that ran while preparing attachments to the main process', async () => {
    const h = createStreamMock();
    h.channel.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, serverName: 'Tika', toolName: 'Extract_Text_from_Document', extractedText: 'hello' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('Podsumuj', [pdf]);

    const preparedTools = h.channel.streamMessage.mock.calls[0][4];
    expect(preparedTools).toHaveLength(1);
    expect(preparedTools[0]).toMatchObject({ toolName: 'Extract_Text_from_Document', serverName: 'Tika', status: 'done', result: 'hello' });

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('expands the category post-turn classification assigned, even after the turn is gone', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');
    h.fireDone('test-session', 'Hi');
    await flush();
    expect(turnOf('test-session')).toBeUndefined();

    useChatStore.getState().applyStreamEvent({
      sessionId: 'test-session',
      turnId: h.turnIdFor('test-session'),
      round: 0,
      event: { type: 'session-categorized', categoryId: 'cat-1' },
    });

    expect(expandCategoryIfCollapsed).toHaveBeenCalledWith('cat-1');
  });

  it('a failed generation: full message in a toast, turn closed', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireError('test-session', 'unauthorized', 401);
    await flush();

    expect(useChatStore.getState().turns.size).toBe(0);

    // History (the marker) is the main process's; the detail lives in the toast.
    expect(systemCalls()).toHaveLength(0);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({
      severity: 'error',
      message: 'Error 401: Authentication failed. Check your API key.',
    });
  });

  it('empty content — no persistence, no stream, no turn', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('   ');
    expect(vi.mocked(mockDb.addMessage)).not.toHaveBeenCalled();
    expect(h.channel.streamMessage).not.toHaveBeenCalled();
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('reuses the pending session when no active session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    mockDb.sessions = [makeSession('pending-1', 'New Chat'), makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = 'pending-1';

    await useChatStore.getState().sendMessage('Hello');
    expect(mockDb.createSession).not.toHaveBeenCalled();
    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'pending-1',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      undefined,
      undefined,
    );
    h.fireDone('pending-1', 'Hi');
    await flush();
  });

  it('creates a numbered "New Chat #N" session when no active or pending session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    mockDb.sessions = [makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = null;
    vi.mocked(mockDb.createSession).mockImplementationOnce(async (name) => {
      const s = makeSession('created-1', name);
      mockDb.sessions.push(s); // createSession appends to the backend list
      return s;
    });

    await useChatStore.getState().sendMessage('Hello');
    // Numbered the same way as the "+" button — no session-naming difference
    // between deferred (first-message) creation and the "+" button.
    expect(mockDb.createSession).toHaveBeenCalledWith('New Chat #1', '', '');
    expect(ss.setPendingSessionId).toHaveBeenCalledWith('created-1');
    expect(ss.switchSession).toHaveBeenCalledWith('created-1');
    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'created-1',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      undefined,
      undefined,
    );
    h.fireDone('created-1', 'Hi');
    await flush();
  });

  it('numbers a deferred "New Chat" session past existing "New Chat #N" sessions (unified with the "+" button)', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    mockDb.sessions = [makeSession('n1', 'New Chat #1'), makeSession('n2', 'New Chat #2')];
    ss.activeSessionId = null;
    ss.pendingSessionId = null;
    vi.mocked(mockDb.createSession).mockImplementationOnce(async (name) => {
      const s = makeSession('created-2', name);
      mockDb.sessions.push(s);
      return s;
    });

    await useChatStore.getState().sendMessage('Hello');
    expect(mockDb.createSession).toHaveBeenCalledWith('New Chat #3', '', '');
    h.fireDone('created-2', 'Hi');
    await flush();
  });

  it('sends full persisted history as windowed messages', async () => {
    const h = createStreamMock();
    vi.mocked(mockDb.getMessages).mockImplementationOnce(
      () =>
        Promise.resolve([
          { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'u1', createdAt: 1 },
          { id: 'm2', sessionId: 'test-session', role: 'assistant' as const, content: 'a1', createdAt: 2 },
          { id: 'm3', sessionId: 'test-session', role: 'user' as const, content: 'u2', createdAt: 3 },
        ]),
    );

    await useChatStore.getState().sendMessage('u2');

    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
      ],
      undefined,
      undefined,
    );
    h.fireDone('test-session', 'a2');
    await flush();
  });

  it('trims history when the model budget is exceeded', async () => {
    const h = createStreamMock();
    const settings = mockedSettings();
    settings.selectedModel = 'm1';
    mockDb.connectionState.models = [{ id: 'm1', name: 'm1', ownedBy: '', maxContextTokens: 260 }];

    const makeMsg = (role: 'user' | 'assistant', label: string, ts: number): Message => ({
      id: `${role}-${label}`,
      sessionId: 'test-session',
      role,
      content: `${label} ` + 'x'.repeat(196),
      createdAt: ts,
    });
    const history: Message[] = [
      makeMsg('user', 'turn1', 1),
      makeMsg('assistant', 'a1', 2),
      makeMsg('user', 'turn2', 3),
      makeMsg('assistant', 'a2', 4),
      makeMsg('user', 'turn3', 5),
      makeMsg('assistant', 'a3', 6),
    ];
    vi.mocked(mockDb.getMessages).mockImplementationOnce(() => Promise.resolve(history));

    await useChatStore.getState().sendMessage('turn3');

    const calls = vi.mocked(h.channel.streamMessage).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const messages = calls[0][2] as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages.some((m) => m.content.includes('turn1 '))).toBe(false);
    expect(messages.length).toBeLessThan(history.length + 1);

    h.fireDone('test-session', 'a3');
    await flush();
  });

  it('excludes system-role DB markers from the payload', async () => {
    const h = createStreamMock();
    vi.mocked(mockDb.getMessages).mockImplementationOnce(
      () =>
        Promise.resolve([
          { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'u1', createdAt: 1 },
          { id: 'm2', sessionId: 'test-session', role: 'system' as const, content: '⏹ Generation stopped', createdAt: 2 },
          { id: 'm3', sessionId: 'test-session', role: 'assistant' as const, content: 'a1', createdAt: 3 },
          { id: 'm4', sessionId: 'test-session', role: 'user' as const, content: 'u2', createdAt: 4 },
        ]),
    );

    await useChatStore.getState().sendMessage('u2');

    const calls = vi.mocked(h.channel.streamMessage).mock.calls;
    const messages = calls[0][2] as Array<{ role: string; content: string }>;
    expect(messages.filter((m) => m.content === '⏹ Generation stopped')).toHaveLength(0);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toBe('You are helpful');

    h.fireDone('test-session', 'a2');
    await flush();
  });

  it('falls back to the single current user message when mockDb.getMessages rejects', async () => {
    const h = createStreamMock();
    vi.mocked(mockDb.getMessages).mockImplementationOnce(
      () => Promise.reject(new Error('DB error')),
    );

    await useChatStore.getState().sendMessage('Hello fallback');

    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello fallback' },
      ],
      undefined,
      undefined,
    );
    h.fireDone('test-session', 'Hi');
    await flush();
  });
});

describe('Chat Store — attachments to the model', () => {
  it('sends image attachments as image_url content parts', async () => {
    const h = createStreamMock();
    const png: FileData = { name: 'cat.png', mimeType: 'image/png', data: new TextEncoder().encode('imgdata') };

    await useChatStore.getState().sendMessage('describe it', [png]);

    expect(vi.mocked(mockDb.addAttachment)).toHaveBeenCalledWith(expect.any(String), png);
    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe it' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${btoa('imgdata')}` } },
          ],
        },
      ],
      undefined,
      undefined,
    );

    h.fireDone('test-session', 'A cat');
    await flush();
  });

  it('sends text-file attachments as embedded text content parts', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('hello file') };

    await useChatStore.getState().sendMessage('read this', [txt]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    expect(messages[0]).toEqual({ role: 'system', content: 'You are helpful' });
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[0]).toEqual({ type: 'text', text: 'read this' });
    expect(parts[1].text).toContain('notes.txt');
    expect(parts[1].text).toContain('hello file');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('asks the main process about every attachment in the session, once', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    expect(h.channel.prepareAttachments).toHaveBeenCalledTimes(1);
    const req = h.channel.prepareAttachments.mock.calls[0][0];
    expect(req.ids).toContain('att-' + req.ids[0].slice(4));
    expect(req.exposeLocalPaths).toBe(true);

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('threads extracted text into the outgoing request', async () => {
    const h = createStreamMock();
    h.channel.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, extractedText: 'THE CONTRACT BODY', extractedBy: 'tika__Extract' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('THE CONTRACT BODY');
    expect(parts[1].text).not.toContain('On disk at:');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('shows a tool chip for the MCP server that read the document', async () => {
    const h = createStreamMock();
    h.channel.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({
        id,
        extractedText: 'BODY',
        extractedBy: 'tika__Extract_Text_from_Document',
        serverName: 'Tika',
        toolName: 'Extract_Text_from_Document',
      })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('Podsumuj', [pdf]);

    // Pre-processing runs before the stream opens, so it never passes through
    // the agentic loop that emits the chips — without this the user sees no
    // sign that their document went through Tika.
    const chips = toolBlocks(requireTurn('test-session'));
    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({
      toolName: 'Extract_Text_from_Document',
      serverName: 'Tika',
      status: 'done',
    });

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('shows a failed tool chip when extraction broke', async () => {
    const h = createStreamMock();
    h.channel.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({
        id,
        error: 'tika exploded',
        serverName: 'Tika',
        toolName: 'Extract_Text_from_Document',
        localPath: '/tmp/doc.pdf',
      })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('Podsumuj', [pdf]);

    expect(toolBlocks(requireTurn('test-session'))[0]).toMatchObject({
      status: 'error',
      error: 'tika exploded',
    });

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('shows no chip when no tool was involved', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('Podsumuj', [pdf]);

    expect(toolBlocks(requireTurn('test-session'))).toHaveLength(0);

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('threads the on-disk path through when nothing could read the file', async () => {
    const h = createStreamMock();
    h.channel.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, localPath: '/Users/b/Downloads/doc.pdf' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('On disk at: /Users/b/Downloads/doc.pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('still sends when preparation fails outright', async () => {
    const h = createStreamMock();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.channel.prepareAttachments.mockRejectedValueOnce(new Error('main process gone'));
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // Degraded to the plain placeholder — never a dropped attachment.
    expect(parts[1].text).toContain('doc.pdf');
    expect(consoleError).toHaveBeenCalledWith('Attachment preparation failed:', expect.any(Error));
    consoleError.mockRestore();

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('still represents a file whose DB row failed to persist', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('body') };
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(mockDb.addAttachment).mockRejectedValueOnce(new Error('disk full'));

    await useChatStore.getState().sendMessage('read this', [txt]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // A swallowed persist error must not turn into a dropped attachment.
    expect(parts[1].text).toContain('notes.txt');
    expect(consoleError).toHaveBeenCalledWith('Failed to persist attachment:', expect.any(Error));
    consoleError.mockRestore();

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('sends an attachment with no accompanying text', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'only.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('', [pdf]);

    expect(h.channel.streamMessage).toHaveBeenCalled();
    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[messages.length - 1].content as Array<{ type: string; text: string }>;
    expect(parts[0].text).toContain('only.pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('announces an unreadable binary instead of silently dropping it', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF-1.4') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.channel.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts[0]).toEqual({ type: 'text', text: 'summarize' });
    // The model must be told a file arrived — the old behaviour dropped it and
    // the model answered "I received no attachment".
    expect(parts[1].text).toContain('doc.pdf');
    expect(parts[1].text).toContain('application/pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('resends prior turns attachments as content parts (blobs via mockDb.getFile)', async () => {
    const h = createStreamMock();
    const imgMeta = { id: 'att-1', messageId: 'm1', filename: 'old.png', mimeType: 'image/png', size: 7 };
    await mockDb.addMessage({ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old question', attachments: [imgMeta] });
    await mockDb.addMessage({ id: 'm2', sessionId: 'test-session', role: 'assistant', content: 'old answer' });
    vi.mocked(mockDb.getFile).mockImplementationOnce(async () => ({
      data: new TextEncoder().encode('old-img'),
      mime: 'image/png',
    }));

    await useChatStore.getState().sendMessage('new question');

    expect(mockDb.getFile).toHaveBeenCalledWith('att-1');
    expect(h.channel.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'old question' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${btoa('old-img')}` } },
          ],
        },
        { role: 'assistant', content: 'old answer' },
        { role: 'user', content: 'new question' },
      ],
      undefined,
      undefined,
    );

    h.fireDone('test-session', 'ok');
    await flush();
  });
});

describe('Chat Store — concurrency (2 sessions)', () => {
  it('both sessions generate concurrently; text renders only for the active one', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.activeSessionId = 'A';

    await useChatStore.getState().sendMessage('message for A');
    ss.activeSessionId = 'B';
    await useChatStore.getState().sendMessage('message for B');

    expect(useChatStore.getState().turns.size).toBe(2);

    h.fireChunk('A', 'a1');
    h.fireChunk('B', 'b1');

    // Each session accumulates into its OWN turn — no cross-talk, and no
    // per-send session filtering needed to achieve it.
    expect(answerText(requireTurn('A'))).toBe('a1');
    expect(answerText(requireTurn('B'))).toBe('b1');

    // A completes in the background
    h.fireDone('A', 'a1');
    await flush();
    expect(useChatStore.getState().turns.has('A')).toBe(false);
    expect(useChatStore.getState().turns.has('B')).toBe(true);

    const pendingEntry = useChatStore.getState().pendingResponses.get('A');
    expect(pendingEntry).toBeDefined();
    expect(typeof pendingEntry?.createdAt).toBe('number');

    // B completes while active
    h.fireDone('B', 'b1');
    await flush();
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('a background failure raises a toast that can take you to the session', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    mockDb.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';

    await useChatStore.getState().sendMessage('message for A');
    ss.activeSessionId = 'B';

    h.fireError('A', 'unreachable');
    await flush();

    expect(useChatStore.getState().turns.has('A')).toBe(false);

    const toast = useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1];
    expect(toast).toMatchObject({
      severity: 'error',
      message: 'Chat A: AI server is not running. Start it and check the endpoint.',
    });
    expect(toast?.action?.label).toBe('Open chat');
    toast?.action?.onClick();
    expect(ss.switchSession).toHaveBeenCalledWith('A');
  });

});

describe('Chat Store — applyStreamEvent (routing and turn isolation)', () => {
  it('drops an event for a session with no open turn', async () => {
    useChatStore.getState().applyStreamEvent({
      sessionId: 'ghost',
      turnId: 'whatever',
      round: 0,
      event: { type: 'done', content: 'x' },
    });
    await flush();
    expect(vi.mocked(mockDb.addMessage)).not.toHaveBeenCalled();
    expect(useChatStore.getState().pendingResponses.size).toBe(0);
  });

  it('drops an event from a superseded turn of the SAME session', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');
    const live = requireTurn('test-session').turnId;

    // A late event from an older turn must not touch the live one.
    useChatStore.getState().applyStreamEvent({
      sessionId: 'test-session',
      turnId: 'stale-turn',
      round: 0,
      event: { type: 'text-delta', text: 'ghost text' },
    });

    expect(requireTurn('test-session').turnId).toBe(live);
    expect(answerText(requireTurn('test-session'))).toBe('');

    h.fireDone('test-session', '');
    await flush();
  });

});

describe('Chat Store — abort', () => {
  it('stopGeneration() aborts the active session — the bubble drops when the main process settles it', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await flush();

    expect(h.channel.abortStream).toHaveBeenCalledWith('test-session');
    // Stopped for the composer (no longer active), but the partial answer
    // stays on screen until the main process has persisted it.
    expect(turnOf('test-session')?.status).toBe('aborted');
    expect(answerText(requireTurn('test-session'))).toBe('Partial');

    h.fireAbortSettled('test-session');
    await flush();
    expect(useChatStore.getState().turns.size).toBe(0);

    // The partial + marker are the main process's writes, not the renderer's.
    expect(assistantCalls()).toHaveLength(0);
    expect(systemCalls()).toHaveLength(0);
  });

  it('abortSession(B) aborts only B — A continues generating', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.activeSessionId = 'A';
    await useChatStore.getState().sendMessage('message for A');
    ss.activeSessionId = 'B';
    await useChatStore.getState().sendMessage('message for B');
    expect(useChatStore.getState().turns.size).toBe(2);

    useChatStore.getState().abortSession('B');
    await flush();

    // A untouched, B stopped + IPC abort for B only
    expect(turnOf('A')?.status).toBe('pending');
    expect(turnOf('B')?.status).toBe('aborted');
    h.fireAbortSettled('B');
    await flush();
    expect(useChatStore.getState().turns.has('B')).toBe(false);
    expect(h.channel.abortStream).toHaveBeenCalledTimes(1);
    expect(h.channel.abortStream).toHaveBeenCalledWith('B');

    // A still completes normally afterwards
    h.fireDone('A', 'A done');
    await flush();
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('abortSession on a session with no open turn is a no-op (no IPC, no state change, no throw)', () => {
    const h = createStreamMock();
    const turnsBefore = useChatStore.getState().turns;
    useChatStore.getState().abortSession('ghost');
    expect(h.channel.abortStream).not.toHaveBeenCalled();
    expect(useChatStore.getState().turns).toBe(turnsBefore);
    expect(useChatStore.getState().turns.size).toBe(0);
  });


  describe('between Stop and the main process\'s settled', () => {
    it('late stream events cannot revive a stopped turn (Stop button stays gone, composer stays free)', async () => {
      const h = createStreamMock();
      await useChatStore.getState().sendMessage('Hello');
      h.fireChunk('test-session', 'Partial');
      useChatStore.getState().stopGeneration();

      // Text already in the IPC pipe / rAF buffer when Stop landed.
      h.fireChunk('test-session', ' + late');
      h.emit('test-session', { type: 'thinking-start' });
      h.emit('test-session', { type: 'done', content: 'Partial + late' });

      const turn = requireTurn('test-session');
      expect(turn.status).toBe('aborted');
      expect(isTurnActive(turn)).toBe(false);
      expect(answerText(turn)).toBe('Partial');

      h.fireAbortSettled('test-session');
      await flush();
      expect(turnOf('test-session')).toBeUndefined();
    });

    it('a resend waits for the stopped turn to settle, so the partial answer lands before the new user row', async () => {
      const h = createStreamMock();
      await useChatStore.getState().sendMessage('First');
      h.fireChunk('test-session', 'Partial');
      useChatStore.getState().stopGeneration();

      let resent = false;
      const resend = useChatStore.getState().sendMessage('Second').then(() => { resent = true; });
      await flush();
      // Nothing written for the second message yet.
      expect(vi.mocked(mockDb.addMessage).mock.calls.filter((c) => c[0].content === 'Second')).toHaveLength(0);
      expect(resent).toBe(false);

      h.fireAbortSettled('test-session');
      await resend;
      expect(vi.mocked(mockDb.addMessage).mock.calls.filter((c) => c[0].content === 'Second')).toHaveLength(1);
      h.fireDone('test-session', 'ok');
      await flush();
    });

    it('a resend does not wait forever if settled never arrives', async () => {
      vi.useFakeTimers();
      try {
        const h = createStreamMock();
        await useChatStore.getState().sendMessage('First');
        useChatStore.getState().stopGeneration();

        const resend = useChatStore.getState().sendMessage('Second');
        await vi.advanceTimersByTimeAsync(6000);
        await resend;
        expect(vi.mocked(mockDb.addMessage).mock.calls.filter((c) => c[0].content === 'Second')).toHaveLength(1);
        h.fireDone('test-session', 'ok');
      } finally {
        vi.useRealTimers();
      }
    });

    it('revert is a no-op until the stopped turn has settled', async () => {
      const h = createStreamMock();
      await useChatStore.getState().sendMessage('First');
      useChatStore.getState().stopGeneration();

      await useChatStore.getState().revertToMessage({ id: 'u1', sessionId: 'test-session', role: 'user', content: 'First', createdAt: 1 });
      expect(mockDb.deleteMessagesFrom).not.toHaveBeenCalled();

      h.fireAbortSettled('test-session');
      await flush();
    });
  });

  describe('a turn that never reached the main process', () => {
    /** A send stuck preparing its attachments — `streamMessage` has not been called. */
    const sendStuckPreparing = async (h: ReturnType<typeof createStreamMock>): Promise<() => void> => {
      let release = (): void => {};
      h.channel.prepareAttachments.mockImplementationOnce(
        (req: PrepareAttachmentsRequest) =>
          new Promise((resolve) => {
            release = () => resolve(req.ids.map((id) => ({ id })));
          }),
      );
      const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };
      void useChatStore.getState().sendMessage('Podsumuj', [pdf]);
      await vi.waitFor(() => expect(turnOf('test-session')?.status).toBe('preparing'));
      return () => release();
    };

    it('Stop settles locally — turn dropped, stopped marker written by the renderer', async () => {
      const h = createStreamMock();
      const release = await sendStuckPreparing(h);

      useChatStore.getState().stopGeneration();
      await flush();

      expect(turnOf('test-session')).toBeUndefined();
      expect(systemCalls()).toHaveLength(1);
      expect(systemCalls()[0].content).toBe(STOPPED_MARKER);

      release();
      await flush();
      // The aborted send never opens a stream.
      expect(h.channel.streamMessage).not.toHaveBeenCalled();
    });

    it('Stop after the session was deleted writes no marker', async () => {
      const h = createStreamMock();
      const release = await sendStuckPreparing(h);

      vi.mocked(mockDb.getSession).mockResolvedValue(null);
      useChatStore.getState().stopGeneration();
      await flush();

      expect(systemCalls()).toHaveLength(0);
      release();
      await flush();
    });
  });
});

describe('Chat Store — revertToMessage', () => {
  /** The renderer's cached list — what the displayed rows come from. */
  const seedCache = (msgs: Message[]): void => {
    queryClient.setQueryData(messagesQueryKey('test-session'), msgs);
  };

  it('deletes the message and everything after it from the DB, then stages the text for the composer', async () => {
    seedCache([
      { id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1 },
      { id: 'm2', sessionId: 'test-session', role: 'assistant', content: 'reply', createdAt: 2 },
      { id: 'm3', sessionId: 'test-session', role: 'user', content: 'second', createdAt: 3 },
    ]);

    await useChatStore.getState().revertToMessage({
      id: 'm3', sessionId: 'test-session', role: 'user', content: 'second', createdAt: 3,
    });

    expect(vi.mocked(mockDb.deleteMessagesFrom)).toHaveBeenCalledWith('test-session', 'm3');
    expect(useChatStore.getState().composerDraft?.text).toBe('second');
    // The displayed list shrinks via the main process's `messages` broadcast
    // (the root bridge refetches) — the store never slices the cache itself.
    expect(queryClient.getQueryData<Message[]>(messagesQueryKey('test-session'))).toHaveLength(3);
  });

  it('restores attachments as pending files, reading the bytes before the delete', async () => {
    const order: string[] = [];
    vi.mocked(mockDb.getFile).mockImplementationOnce(async () => {
      order.push('getFile');
      return { data: new Uint8Array([1, 2, 3]), mime: 'image/png' };
    });
    vi.mocked(mockDb.deleteMessagesFrom).mockImplementationOnce(async () => {
      order.push('delete');
    });
    useChatStore.setState({ pendingFiles: [] });

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'see', createdAt: 1,
      attachments: [{ id: 'att-1', messageId: 'm1', filename: 'shot.png', mimeType: 'image/png', size: 3 }],
    });

    expect(order).toEqual(['getFile', 'delete']);
    const files = useChatStore.getState().pendingFiles;
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('shot.png');
    expect(files[0].type).toBe('image/png');
  });

  it('consecutive reverts replace the pending files instead of stacking them', async () => {
    vi.mocked(mockDb.getFile).mockImplementation(async () => ({ data: new Uint8Array([1]), mime: 'image/png' }));
    useChatStore.setState({ pendingFiles: [new File(['old'], 'old.png', { type: 'image/png' })] });
    const msg = {
      id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'see', createdAt: 1,
      attachments: [{ id: 'att-1', messageId: 'm1', filename: 'shot.png', mimeType: 'image/png', size: 1 }],
    };

    await useChatStore.getState().revertToMessage(msg);
    await useChatStore.getState().revertToMessage(msg);

    const files = useChatStore.getState().pendingFiles;
    expect(files.map((f) => f.name)).toEqual(['shot.png']);
    vi.mocked(mockDb.getFile).mockReset();
  });

  it('does not delete anything when an attachment cannot be read', async () => {
    vi.mocked(mockDb.getFile).mockResolvedValueOnce(null as never);
    vi.mocked(mockDb.deleteMessagesFrom).mockClear();

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'see', createdAt: 1,
      attachments: [{ id: 'att-1', messageId: 'm1', filename: 'shot.png', mimeType: 'image/png', size: 3 }],
    });

    expect(mockDb.deleteMessagesFrom).not.toHaveBeenCalled();
  });

  it('a second revert with the SAME message text still produces a fresh draft (distinct id)', async () => {
    const msg = { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'repeat', createdAt: 1 };
    seedCache([msg]);

    await useChatStore.getState().revertToMessage(msg);
    const firstId = useChatStore.getState().composerDraft?.id;

    // Resend unchanged (via the backend, as `sendMessage` does), then revert
    // the same message again.
    await mockDb.addMessage(msg);
    await useChatStore.getState().revertToMessage(msg);
    const secondId = useChatStore.getState().composerDraft?.id;

    expect(useChatStore.getState().composerDraft?.text).toBe('repeat');
    expect(secondId).not.toBe(firstId);
  });

  it('is a no-op while the session has an active turn', async () => {
    useChatStore.setState({ turns: new Map([['test-session', createTurn('test-session', 't1', 'streaming', Date.now())]]) });

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1,
    });

    expect(vi.mocked(mockDb.deleteMessagesFrom)).not.toHaveBeenCalled();
    expect(useChatStore.getState().composerDraft).toBeNull();
  });

  it('on a DB failure, shows an error toast and leaves the cached list untouched', async () => {
    seedCache([
      { id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1 },
    ]);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(mockDb.deleteMessagesFrom).mockRejectedValueOnce(new Error('boom'));

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1,
    });

    expect(consoleError).toHaveBeenCalledWith('Failed to revert:', expect.any(Error));
    consoleError.mockRestore();
    expect(queryClient.getQueryData<Message[]>(messagesQueryKey('test-session'))).toHaveLength(1);
    const toast = useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1];
    expect(toast).toMatchObject({ severity: 'error', message: 'Failed to revert' });
  });
});

describe('Chat Store — retryLastTurn', () => {
  const seed = async (rows: Array<Omit<Message, 'createdAt' | 'sessionId'>>): Promise<void> => {
    for (const r of rows) await mockDb.addMessage({ sessionId: 'test-session', ...r });
    vi.mocked(mockDb.addMessage).mockClear();
  };

  it('drops the partial answer + marker, adds NO user row, and gives the model the earlier tool results', async () => {
    const h = createStreamMock();
    await seed([
      { id: 'u1', role: 'user', content: 'Check gowork' },
      {
        id: 'a1',
        role: 'assistant',
        content: 'Otwórzmy go.',
        toolCalls: [{ callId: 'c1', toolName: 'search', serverName: 'SearxNG', status: 'done', result: 'RESULT-TEXT' }],
      },
      { id: 'm1', role: 'system', content: '⚠ Generation failed' },
    ]);

    await useChatStore.getState().retryLastTurn();

    expect(vi.mocked(mockDb.deleteMessagesFrom)).toHaveBeenCalledWith('test-session', 'a1');
    expect(vi.mocked(mockDb.addMessage)).not.toHaveBeenCalled();
    expect(h.channel.streamMessage).toHaveBeenCalledTimes(1);
    const context = h.channel.streamMessage.mock.calls[0][2] as Array<{ role: string; content: string }>;
    const last = context[context.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toContain('Check gowork');
    expect(last.content).toContain('RESULT-TEXT');
    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('is a no-op when the session did not end in a failed/stopped turn', async () => {
    const h = createStreamMock();
    await seed([
      { id: 'u1', role: 'user', content: 'q' },
      { id: 'a1', role: 'assistant', content: 'done answer' },
    ]);
    await useChatStore.getState().retryLastTurn();
    expect(vi.mocked(mockDb.deleteMessagesFrom)).not.toHaveBeenCalled();
    expect(h.channel.streamMessage).not.toHaveBeenCalled();
  });

  it('is a no-op while a turn is open', async () => {
    const h = createStreamMock();
    await seed([
      { id: 'u1', role: 'user', content: 'q' },
      { id: 'm1', role: 'system', content: '⏹ Generation stopped' },
    ]);
    useChatStore.setState({ turns: new Map([['test-session', createTurn('test-session', 't1', 'streaming', Date.now())]]) });
    await useChatStore.getState().retryLastTurn();
    expect(h.channel.streamMessage).not.toHaveBeenCalled();
  });
});

describe('Chat Store — settling a pending session', () => {
  it('promotes the pending session to active when the user is still on it when it finishes', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.activeSessionId = 'P';
    ss.pendingSessionId = 'P';

    await useChatStore.getState().sendMessage('Hello');
    h.fireDone('P', 'Hi there');
    await flush();

    expect(ss.promotePendingToActive).toHaveBeenCalledTimes(1);
    expect(ss.setPendingSessionId).not.toHaveBeenCalled();
  });

  // Regression test for the bug where finishing a background session's FIRST
  // response ("New Chat" → pending) silently yanked activeSessionId back to
  // it, even though the user had already navigated to another session — from
  // the user's seat, indistinguishable from that OTHER session's generation
  // being interrupted.
  it('does NOT steal focus when the pending session finishes after the user switched away', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.activeSessionId = 'P';
    ss.pendingSessionId = 'P';

    await useChatStore.getState().sendMessage('Hello');

    // The user navigates away from the still-streaming pending session.
    ss.activeSessionId = 'S';

    h.fireDone('P', 'Hi there');
    await flush();

    // No navigation hijack: promotePendingToActive (which sets
    // activeSessionId) must not run — only the "no longer hidden in the
    // sidebar" flag is cleared.
    expect(ss.promotePendingToActive).not.toHaveBeenCalled();
    expect(ss.setPendingSessionId).toHaveBeenCalledWith(null);
  });
});

describe('autoResolveIndicators (pure TTL check)', () => {
  const now = 1_000_000_000_000;
  const TOL = 6 * 60 * 1000; // past the 5-min TTL

  it('removes stale pendingResponses and keeps fresh ones', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['stale', { messageId: 'm1', createdAt: now - TOL }],
      ['fresh', { messageId: 'm2', createdAt: now - 10 * 1000 }],
    ]);
    const update = autoResolveIndicators({ pendingResponses: pending }, now);
    expect(update.pendingResponses?.size).toBe(1);
    expect(update.pendingResponses?.has('fresh')).toBe(true);
    expect(update.pendingResponses?.has('stale')).toBe(false);
  });

  it('returns no update when everything is fresh', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['s1', { messageId: 'm1', createdAt: now - 1000 }],
    ]);
    const update = autoResolveIndicators({ pendingResponses: pending }, now);
    expect(Object.keys(update)).toHaveLength(0);
  });
});

describe('Chat Store — MCP tool chips on the turn', () => {
  // The chip bookkeeping itself (insert, update by callId, ordering,
  // preamble retraction) is a pure-reducer concern and lives in
  // turnReducer.test.ts. What belongs here is that the store routes the
  // events onto the right session's turn.
  it('routes tool events onto the active session\'s turn and leaves the answer intact', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Read the file');

    h.fireChunk('test-session', 'Let me check…', 0);
    h.fireToolCall('test-session', { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo' }, 0);
    h.fireToolResult('test-session', { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'done', result: '42' }, 0);
    h.fireChunk('test-session', 'The answer is 42.', 1);

    const turn = requireTurn('test-session');
    expect(toolBlocks(turn)).toHaveLength(1);
    expect(toolBlocks(turn)[0]).toMatchObject({ callId: 'c1', status: 'done', result: '42' });
    // The narration before the tool call is not part of the answer.
    expect(answerText(turn)).toBe('The answer is 42.');

    h.fireDone('test-session', 'The answer is 42.');
    await flush();
  });

  it('records files a tool produced on the turn', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Convert it');

    h.emit('test-session', {
      type: 'artifact',
      filename: 'out.pdf',
      mimeType: 'application/pdf',
      size: 10,
      path: '/tmp/out.pdf',
    });

    expect(requireTurn('test-session').artifacts).toEqual([
      { sessionId: 'test-session', filename: 'out.pdf', mimeType: 'application/pdf', size: 10, path: '/tmp/out.pdf' },
    ]);

    h.fireDone('test-session', '');
    await flush();
  });
});

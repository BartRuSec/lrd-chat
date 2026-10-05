import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { DEFAULT_MODEL } from '@lrdchat/constants';
import {
  useChatStore,
  generateTitleWithAI,
  generateSessionTitle,
  isTooShortOrGeneric,
  autoResolveIndicators,
} from './chatStore';
import { useSessionStore } from './sessionStore';
import { useSettingsStore } from './settingsStore';
import { useUiStore } from './uiStore';
import type { Session, Message, LRDChatAPI, PendingResponseEntry, FileData, PrepareAttachmentsRequest, AttachmentMeta } from '../types';
import type { GenerationErrorKind, StreamEnvelope, StreamEvent } from '@lrdchat/stream';
import { answerText, createTurn, toolBlocks, type TurnState } from '../utils/turnReducer';
import { FAILED_MARKER, STOPPED_MARKER } from './chat/finalizeTurn';

// In-memory message store backing the `window.electron` db fns — mirrors the
// real backend's per-session message semantics (append, truncate-from).
const mockDb = vi.hoisted(() => {
  const store: Map<string, Message[]> = new Map();
  return {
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
    reset: () => { store.clear(); },
  };
});

vi.stubGlobal('electron', mockDb);

vi.mock('./sessionStore', () => {
  const sessionState: {
    activeSessionId: string | null;
    pendingSessionId: string | null;
    sessions: Session[];
    createSession: Mock;
    setPendingSessionId: Mock;
    promotePendingToActive: Mock;
    switchSession: Mock;
    renameSession: Mock;
    deleteSession: Mock;
    applyAutoAssignedCategory: Mock;
  } = {
    activeSessionId: 'test-session',
    pendingSessionId: null,
    sessions: [],
    createSession: vi.fn(),
    setPendingSessionId: vi.fn(),
    promotePendingToActive: vi.fn(),
    switchSession: vi.fn(),
    renameSession: vi.fn().mockResolvedValue(undefined),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    applyAutoAssignedCategory: vi.fn(),
  };
  return {
    useSessionStore: {
      getState: () => sessionState,
    },
  };
});

vi.mock('./categoryStore', () => {
  const categoryState: { expandCategoryIfCollapsed: Mock } = {
    expandCategoryIfCollapsed: vi.fn(),
  };
  return {
    useCategoryStore: {
      getState: () => categoryState,
    },
  };
});

vi.mock('./settingsStore', () => {
  const settingsState: {
    apiEndpoint: string;
    apiKey: string;
    systemPrompt: string;
    temperature: number;
    maxTokens: number;
    selectedModel: string;
    apiType: string;
    models: Array<{ id: string; name: string; ownedBy: string; maxContextTokens?: number }>;
    checkBackendConnection: Mock;
  } = {
    apiEndpoint: 'http://localhost:1234/v1',
    apiKey: '',
    systemPrompt: 'You are helpful',
    temperature: 0.7,
    maxTokens: 4096,
    selectedModel: '',
    apiType: 'openai',
    models: [],
    checkBackendConnection: vi.fn().mockResolvedValue(undefined),
  };
  return {
    useSettingsStore: {
      getState: () => settingsState,
    },
  };
});

// ── Test helpers ──────────────────────────────────────────────────────────────

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const makeSession = (id: string, name: string): Session => ({
  id,
  name,
  model: '',
  systemPrompt: '',
  categoryId: null,
  createdAt: 1,
  updatedAt: 1,
});

const mockedSessionState = (): {
  activeSessionId: string | null;
  pendingSessionId: string | null;
  sessions: Session[];
  createSession: Mock;
  setPendingSessionId: Mock;
  promotePendingToActive: Mock;
  switchSession: Mock;
  renameSession: Mock;
  deleteSession: Mock;
  applyAutoAssignedCategory: Mock;
} => useSessionStore.getState() as unknown as ReturnType<typeof mockedSessionState>;

const mockedSettings = (): {
  apiEndpoint: string;
  apiKey: string;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  selectedModel: string;
  apiType: string;
  models: Array<{ id: string; name: string; ownedBy: string; maxContextTokens?: number }>;
  checkBackendConnection: Mock;
} => useSettingsStore.getState() as unknown as ReturnType<typeof mockedSettings>;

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

  const electron = {
    ...mockDb,
    streamMessage: vi.fn(),
    prepareAttachments: vi.fn(async (req: PrepareAttachmentsRequest) => req.ids.map((id) => ({ id }))),
    getPathForFile: vi.fn(() => '/Users/b/Downloads/from-picker'),
    abortStream: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue('AI Title'),
    onStreamEvent: (cb: (e: StreamEnvelope) => void) => {
      eventCbs.push(cb);
      return vi.fn();
    },
  };

  (window as unknown as { electron?: LRDChatAPI }).electron = electron as unknown as LRDChatAPI;

  /** The turn the store opened for this session, from its streamMessage call. */
  const turnIdFor = (sessionId: string): string => {
    const call = [...electron.streamMessage.mock.calls].reverse().find((c) => c[0] === sessionId);
    return (call?.[1] as string) ?? 'unknown-turn';
  };

  const emit = (sessionId: string, event: StreamEvent, round = 0): void => {
    const envelope: StreamEnvelope = { sessionId, turnId: turnIdFor(sessionId), round, event };
    useChatStore.getState().applyStreamEvent(envelope);
    eventCbs.forEach((cb) => cb(envelope));
  };

  return {
    electron,
    emit,
    turnIdFor,
    fireChunk: (sessionId: string, chunk: string, round = 0) => emit(sessionId, { type: 'text-delta', text: chunk }, round),
    fireDone: (sessionId: string, content: string, model?: string) => emit(sessionId, { type: 'done', content, model }),
    fireError: (sessionId: string, kind: GenerationErrorKind = 'other', status?: number) =>
      emit(sessionId, { type: 'error', kind, status, raw: 'raw backend text' }),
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
  ss.sessions = [makeSession('test-session', 'My Chat')];
  const settings = mockedSettings();
  settings.selectedModel = '';
  useChatStore.setState({
    messages: [],
    turns: new Map(),
    pendingResponses: new Map(),
    composerDraft: null,
  });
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
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello there' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      undefined,
    );
    h.fireDone('test-session', 'Hi!');
    await flush();
  });

  it('forwards an explicit reasoningEnabled through to electron.streamMessage', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello there', undefined, false);

    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello there' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      false,
    );
    h.fireDone('test-session', 'Hi!');
    await flush();
  });

  it('completes on done — assistant persisted exactly once, turn closed', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Hello');
    h.fireChunk('test-session', ' back');
    expect(answerText(requireTurn('test-session'))).toBe('Hello back');

    h.fireDone('test-session', 'Hello back');
    await flush();

    expect(useChatStore.getState().turns.size).toBe(0);

    // I3 — exactly one assistant write
    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ role: 'assistant', content: 'Hello back', sessionId: 'test-session' });
  });

  it('does NOT add a stopped marker on normal completion', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');
    h.fireDone('test-session', 'Hi');
    await flush();
    expect(systemCalls()).toHaveLength(0);
  });

  it('a failed generation with no text: short marker in history, full message in a toast', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireError('test-session', 'unauthorized', 401);
    await flush();

    expect(useChatStore.getState().turns.size).toBe(0);

    // No empty assistant bubble is written for a generation that produced nothing.
    expect(assistantCalls()).toHaveLength(0);
    // History keeps only the short marker — the detail lives in the toast, so
    // the user is never told the same thing twice.
    const systems = systemCalls();
    expect(systems).toHaveLength(1);
    expect(systems[0].content).toBe(FAILED_MARKER);
    expect(useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1]).toMatchObject({
      severity: 'error',
      message: 'Error 401: Authentication failed. Check your API key.',
    });
  });

  it('a failed generation that produced text keeps the partial answer', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Half an ans');
    h.fireError('test-session', 'unreachable');
    await flush();

    expect(assistantCalls()).toHaveLength(1);
    expect(assistantCalls()[0].content).toBe('Half an ans');
    expect(systemCalls()[0].content).toBe(FAILED_MARKER);
  });

  it('empty content — no persistence, no stream, no turn', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('   ');
    expect(vi.mocked(mockDb.addMessage)).not.toHaveBeenCalled();
    expect(h.electron.streamMessage).not.toHaveBeenCalled();
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('reuses the pending session when no active session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('pending-1', 'New Chat'), makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = 'pending-1';

    await useChatStore.getState().sendMessage('Hello');
    expect(ss.createSession).not.toHaveBeenCalled();
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'pending-1',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      undefined,
    );
    h.fireDone('pending-1', 'Hi');
    await flush();
  });

  it('creates a numbered "New Chat #N" session when no active or pending session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = null;
    ss.createSession.mockImplementation(async () => {
      const s = makeSession('created-1', 'New Chat #1');
      ss.sessions = [s, ...ss.sessions]; // createSession appends to the session list (real-store behavior)
      return s;
    });

    await useChatStore.getState().sendMessage('Hello');
    // Numbered the same way as the "+" button — no session-naming difference
    // between deferred (first-message) creation and the "+" button.
    expect(ss.createSession).toHaveBeenCalledWith('New Chat', '', '', 1);
    expect(ss.setPendingSessionId).toHaveBeenCalledWith('created-1');
    expect(ss.switchSession).toHaveBeenCalledWith('created-1');
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'created-1',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      undefined,
    );
    h.fireDone('created-1', 'Hi');
    await flush();
  });

  it('numbers a deferred "New Chat" session past existing "New Chat #N" sessions (unified with the "+" button)', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('n1', 'New Chat #1'), makeSession('n2', 'New Chat #2')];
    ss.activeSessionId = null;
    ss.pendingSessionId = null;
    ss.createSession.mockImplementation(async () => makeSession('created-2', 'New Chat #3'));

    await useChatStore.getState().sendMessage('Hello');
    expect(ss.createSession).toHaveBeenCalledWith('New Chat', '', '', 3);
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

    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'u2' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      undefined,
    );
    h.fireDone('test-session', 'a2');
    await flush();
  });

  it('trims history when the model budget is exceeded', async () => {
    const h = createStreamMock();
    const settings = mockedSettings();
    settings.selectedModel = 'm1';
    settings.models = [{ id: 'm1', name: 'm1', ownedBy: '', maxContextTokens: 260 }];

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

    const calls = vi.mocked(h.electron.streamMessage).mock.calls;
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

    const calls = vi.mocked(h.electron.streamMessage).mock.calls;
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

    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      expect.any(String),
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello fallback' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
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
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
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
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
      undefined,
    );

    h.fireDone('test-session', 'A cat');
    await flush();
  });

  it('sends text-file attachments as embedded text content parts', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('hello file') };

    await useChatStore.getState().sendMessage('read this', [txt]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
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

    expect(h.electron.prepareAttachments).toHaveBeenCalledTimes(1);
    const req = h.electron.prepareAttachments.mock.calls[0][0];
    expect(req.ids).toContain('att-' + req.ids[0].slice(4));
    expect(req.exposeLocalPaths).toBe(true);

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('threads extracted text into the outgoing request', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, extractedText: 'THE CONTRACT BODY', extractedBy: 'tika__Extract' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('THE CONTRACT BODY');
    expect(parts[1].text).not.toContain('On disk at:');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('shows a tool chip for the MCP server that read the document', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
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
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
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
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, localPath: '/Users/b/Downloads/doc.pdf' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('On disk at: /Users/b/Downloads/doc.pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('still sends when preparation fails outright', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockRejectedValueOnce(new Error('main process gone'));
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // Degraded to the plain placeholder — never a dropped attachment.
    expect(parts[1].text).toContain('doc.pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('still represents a file whose DB row failed to persist', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('body') };
    vi.mocked(mockDb.addAttachment).mockRejectedValueOnce(new Error('disk full'));

    await useChatStore.getState().sendMessage('read this', [txt]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // A swallowed persist error must not turn into a dropped attachment.
    expect(parts[1].text).toContain('notes.txt');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('sends an attachment with no accompanying text', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'only.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    await useChatStore.getState().sendMessage('', [pdf]);

    expect(h.electron.streamMessage).toHaveBeenCalled();
    const [, , messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[messages.length - 1].content as Array<{ type: string; text: string }>;
    expect(parts[0].text).toContain('only.pdf');

    h.fireDone('test-session', 'ok');
    await flush();
  });

  it('announces an unreadable binary instead of silently dropping it', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF-1.4') };

    await useChatStore.getState().sendMessage('summarize', [pdf]);

    const [, , messages] = h.electron.streamMessage.mock.calls[0];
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
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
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
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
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
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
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

    const aAssistants = assistantCalls().filter((m) => m.sessionId === 'A');
    expect(aAssistants).toHaveLength(1);
    expect(aAssistants[0].content).toBe('a1');
    const pendingEntry = useChatStore.getState().pendingResponses.get('A');
    expect(pendingEntry).toBeDefined();
    expect(typeof pendingEntry?.createdAt).toBe('number');

    // B completes while active
    h.fireDone('B', 'b1');
    await flush();
    expect(useChatStore.getState().turns.size).toBe(0);
    expect(assistantCalls().filter((m) => m.sessionId === 'B')).toHaveLength(1);
  });

  it('a background failure raises a toast that can take you to the session', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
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

    // The marker lands in A's history only.
    const aSystems = systemCalls().filter((m) => m.sessionId === 'A');
    expect(aSystems).toHaveLength(1);
    expect(aSystems[0].content).toBe(FAILED_MARKER);
    expect(systemCalls().filter((m) => m.sessionId === 'B')).toHaveLength(0);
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

  it('a failure re-checks backend connectivity (fire-and-forget)', async () => {
    const settings = mockedSettings();
    settings.checkBackendConnection.mockClear();
    settings.checkBackendConnection.mockResolvedValue(undefined);

    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');
    h.fireError('test-session', 'unreachable');
    await flush();

    expect(settings.checkBackendConnection).toHaveBeenCalledTimes(1);
  });

  it('a dropped failure event does NOT re-check connectivity', async () => {
    const settings = mockedSettings();
    settings.checkBackendConnection.mockClear();
    settings.checkBackendConnection.mockResolvedValue(undefined);

    useChatStore.getState().applyStreamEvent({
      sessionId: 'ghost',
      turnId: 'whatever',
      round: 0,
      event: { type: 'error', kind: 'other', raw: 'boom' },
    });
    await flush();

    expect(settings.checkBackendConnection).not.toHaveBeenCalled();
  });
});

describe('Chat Store — abort', () => {
  it('stopGeneration() aborts the active generating session — partial + marker persisted', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await flush();

    expect(h.electron.abortStream).toHaveBeenCalledWith('test-session');
    expect(useChatStore.getState().turns.size).toBe(0);

    // Partial text survives the stop — with the old per-turn buffering it did
    // not, because no chunk reached the renderer before the final round.
    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('Partial');
    expect(systemCalls()).toHaveLength(1);
    expect(systemCalls()[0].content).toBe(STOPPED_MARKER);
  });

  it('abortSession(B) aborts only B — A continues generating', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';
    await useChatStore.getState().sendMessage('message for A');
    ss.activeSessionId = 'B';
    await useChatStore.getState().sendMessage('message for B');
    expect(useChatStore.getState().turns.size).toBe(2);

    useChatStore.getState().abortSession('B');
    await flush();

    // A untouched, B settled + IPC abort for B only
    expect(turnOf('A')).toBeDefined();
    expect(useChatStore.getState().turns.has('B')).toBe(false);
    expect(h.electron.abortStream).toHaveBeenCalledTimes(1);
    expect(h.electron.abortStream).toHaveBeenCalledWith('B');

    // A still completes normally afterwards
    h.fireDone('A', 'A done');
    await flush();
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('abortSession on a session with no open turn is a no-op (no IPC, no state change, no throw)', () => {
    const h = createStreamMock();
    const turnsBefore = useChatStore.getState().turns;
    useChatStore.getState().abortSession('ghost');
    expect(h.electron.abortStream).not.toHaveBeenCalled();
    expect(useChatStore.getState().turns).toBe(turnsBefore);
    expect(useChatStore.getState().turns.size).toBe(0);
  });

  it('abort after the session was deleted — no orphaned persistence', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');
    h.fireChunk('test-session', 'Partial');
    await flush();

    // deleteSession removed the session (it also aborts; simulate the post-state)
    mockedSessionState().sessions = [];
    useChatStore.getState().stopGeneration();
    await flush();

    // Only the user message was ever written — no partial, no marker
    expect(assistantCalls()).toHaveLength(0);
    expect(systemCalls()).toHaveLength(0);
  });
});

describe('Chat Store — clearChat (F-04: display state only)', () => {
  it('clears display state — generation state is untouched', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['other', { messageId: 'm1', createdAt: Date.now() }],
    ]);
    const otherTurn = createTurn('other', 'turn-other', 'streaming', 1);
    useChatStore.setState({
      messages: [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'x', createdAt: 1 }],
      turns: new Map([['other', otherTurn]]),
      pendingResponses: pending,
    });

    useChatStore.getState().clearChat();

    expect(useChatStore.getState().messages).toEqual([]);
    // Generation state untouched — another session is still generating.
    expect(useChatStore.getState().turns.get('other')).toBe(otherTurn);
    expect(useChatStore.getState().pendingResponses).toBe(pending);
  });
});

describe('Chat Store — messages', () => {
  it('loadMessages sets messages from the DB', async () => {
    const msgs: Message[] = [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old', createdAt: 1 }];
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce(msgs);
    await useChatStore.getState().loadMessages('test-session');
    expect(useChatStore.getState().messages).toEqual(msgs);
  });

  it('loadMessages discards a stale result when the active session changed in flight', async () => {
    const msgs: Message[] = [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old', createdAt: 1 }];
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce(msgs);
    mockedSessionState().activeSessionId = 'other-session';
    await useChatStore.getState().loadMessages('test-session');
    expect(useChatStore.getState().messages).toEqual([]);
  });

  it('addMessage persists and appends to the active session array', async () => {
    const msg = await useChatStore.getState().addMessage({
      id: 'm1',
      sessionId: 'test-session',
      role: 'user',
      content: 'Hello',
    });
    expect(vi.mocked(mockDb.addMessage)).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].content).toBe('Hello');
    expect(msg.content).toBe('Hello');
  });

});

describe('Chat Store — revertToMessage', () => {
  it('deletes the message and everything after it from the DB and from displayed messages, then stages the text for the composer', async () => {
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([
      { id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1 },
      { id: 'm2', sessionId: 'test-session', role: 'assistant', content: 'reply', createdAt: 2 },
      { id: 'm3', sessionId: 'test-session', role: 'user', content: 'second', createdAt: 3 },
    ]);
    await useChatStore.getState().loadMessages('test-session');

    await useChatStore.getState().revertToMessage({
      id: 'm3', sessionId: 'test-session', role: 'user', content: 'second', createdAt: 3,
    });

    expect(vi.mocked(mockDb.deleteMessagesFrom)).toHaveBeenCalledWith('test-session', 'm3');
    expect(useChatStore.getState().messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(useChatStore.getState().composerDraft?.text).toBe('second');
  });

  it('a second revert with the SAME message text still produces a fresh draft (distinct id)', async () => {
    const msg = { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'repeat', createdAt: 1 };
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([msg]);
    await useChatStore.getState().loadMessages('test-session');

    await useChatStore.getState().revertToMessage(msg);
    const firstId = useChatStore.getState().composerDraft?.id;

    // Resend unchanged, then revert the same message again.
    await useChatStore.getState().addMessage(msg);
    await useChatStore.getState().revertToMessage(msg);
    const secondId = useChatStore.getState().composerDraft?.id;

    expect(useChatStore.getState().composerDraft?.text).toBe('repeat');
    expect(secondId).not.toBe(firstId);
  });

  it('is a no-op while the session has an active turn', async () => {
    useChatStore.setState({ turns: new Map([['test-session', createTurn('test-session', 't1', 'streaming', Date.now())]]) });
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([
      { id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1 },
    ]);
    await useChatStore.getState().loadMessages('test-session');

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1,
    });

    expect(vi.mocked(mockDb.deleteMessagesFrom)).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().composerDraft).toBeNull();
  });

  it('on a DB failure, shows an error toast and leaves displayed messages untouched', async () => {
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([
      { id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1 },
    ]);
    await useChatStore.getState().loadMessages('test-session');
    vi.mocked(mockDb.deleteMessagesFrom).mockRejectedValueOnce(new Error('boom'));

    await useChatStore.getState().revertToMessage({
      id: 'm1', sessionId: 'test-session', role: 'user', content: 'first', createdAt: 1,
    });

    expect(useChatStore.getState().messages).toHaveLength(1);
    const toast = useUiStore.getState().toasts[useUiStore.getState().toasts.length - 1];
    expect(toast).toMatchObject({ severity: 'error', message: 'Failed to revert' });
  });
});

describe('Chat Store — messages (sequence guard against loadMessages races)', () => {
  it('two overlapping loadMessages resolved out of order: the later-issued one wins', async () => {
    const older: Message[] = [{ id: 'm-old', sessionId: 'test-session', role: 'user', content: 'old', createdAt: 1 }];
    const newer: Message[] = [{ id: 'm-new', sessionId: 'test-session', role: 'user', content: 'new', createdAt: 2 }];

    let resolveFirst: (v: Message[]) => void = () => {};
    const firstPromise = new Promise<Message[]>((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(mockDb.getMessages).mockImplementationOnce(() => firstPromise).mockImplementationOnce(() => Promise.resolve(newer));

    // Issued first, but its IPC round-trip resolves LAST.
    const p1 = useChatStore.getState().loadMessages('test-session');
    // Issued second, resolves first.
    const p2 = useChatStore.getState().loadMessages('test-session');
    await p2;
    expect(useChatStore.getState().messages).toEqual(newer);

    resolveFirst(older);
    await p1;
    // The stale, later-resolving load must not clobber the newer result.
    expect(useChatStore.getState().messages).toEqual(newer);
  });

  it('addMessage during an in-flight loadMessages for the same session survives the load resolving', async () => {
    // Establish that `messages` already belongs to 'test-session' — the
    // realistic precondition (the user is already looking at this session)
    // before the race below begins.
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([]);
    await useChatStore.getState().loadMessages('test-session');

    let resolveLoad: (v: Message[]) => void = () => {};
    const loadPromise = new Promise<Message[]>((resolve) => {
      resolveLoad = resolve;
    });
    vi.mocked(mockDb.getMessages).mockImplementationOnce(() => loadPromise);

    // Issued BEFORE the optimistic append below.
    const loadDone = useChatStore.getState().loadMessages('test-session');
    await useChatStore.getState().addMessage({ id: 'm-user', sessionId: 'test-session', role: 'user', content: 'hi' });
    expect(useChatStore.getState().messages).toHaveLength(1);

    // The stale load resolves afterwards, with a snapshot that predates the send.
    resolveLoad([]);
    await loadDone;
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].id).toBe('m-user');
  });

  it('addMessage for a just-switched-to session does NOT append onto the still-displayed previous session — and the incoming load is not blocked', async () => {
    // The user is on session B; `messages` holds B's rows.
    mockedSessionState().activeSessionId = 'session-b';
    vi.mocked(mockDb.getMessages).mockResolvedValueOnce([
      { id: 'm-b', sessionId: 'session-b', role: 'user', content: 'from B', createdAt: 1 },
    ]);
    await useChatStore.getState().loadMessages('session-b');
    expect(useChatStore.getState().messages).toHaveLength(1);

    // The user switches to session A — activeSessionId flips immediately,
    // but `messages` is not cleared first (App.tsx's real behavior) and the
    // load for A has not resolved yet.
    mockedSessionState().activeSessionId = 'session-a';
    let resolveLoadA: (v: Message[]) => void = () => {};
    const loadAPromise = new Promise<Message[]>((resolve) => {
      resolveLoadA = resolve;
    });
    vi.mocked(mockDb.getMessages).mockImplementationOnce(() => loadAPromise);
    const loadADone = useChatStore.getState().loadMessages('session-a');

    // The user sends in A before that load resolves.
    await useChatStore.getState().addMessage({ id: 'm-a', sessionId: 'session-a', role: 'user', content: 'from A' });
    // Must NOT have landed on B's still-displayed array.
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].id).toBe('m-b');

    // The in-flight load for A must not have been invalidated by the send —
    // it lands with A's real row (persisted by `addMessage`'s db write) once
    // `mockDb.getMessages` would actually return it; here the resolved value
    // simulates that.
    resolveLoadA([{ id: 'm-a', sessionId: 'session-a', role: 'user', content: 'from A', createdAt: 2 }]);
    await loadADone;
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].id).toBe('m-a');
  });

  it('addMessage for a brand-new chat appends immediately even before its loadMessages resolves (messages is currently empty)', async () => {
    // `messages` is empty and `messagesSessionId` (if set at all) is stale —
    // this is the deferred-session-create path in `sendMessage`: switchSession
    // has already flipped to the new session, but its `loadMessages` has not
    // resolved yet. An empty array belongs to no session, so there is nothing
    // to corrupt — the send must still echo immediately.
    expect(useChatStore.getState().messages).toHaveLength(0);

    const msg = await useChatStore
      .getState()
      .addMessage({ id: 'm-first', sessionId: 'brand-new-session', role: 'user', content: 'hello' });

    expect(msg.id).toBe('m-first');
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].id).toBe('m-first');
  });
});

describe('Chat Store — title generation on completion', () => {
  it('renames a "New Chat" session with the AI title on successful completion', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('My Title');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat')];

    await useChatStore.getState().sendMessage('How do I center a div using flexbox?');
    h.fireDone('test-session', 'Hi there');
    await flush();

    await vi.waitFor(() => {
      expect(mockedSessionState().renameSession).toHaveBeenCalledWith('test-session', 'My Title');
    });
  });

  it('also renames numbered "New Chat #1" sessions on completion (D-5)', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('Numbered Title');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat #1')];

    await useChatStore.getState().sendMessage('How do I center a div using flexbox?');
    h.fireDone('test-session', 'Hi there');
    await flush();

    await vi.waitFor(() => {
      expect(mockedSessionState().renameSession).toHaveBeenCalledWith('test-session', 'Numbered Title');
    });
  });

  it('does NOT rename a session with a custom (renamed) name', async () => {
    const h = createStreamMock();
    mockedSessionState().sessions = [makeSession('test-session', 'My Custom Name')];

    await useChatStore.getState().sendMessage('Hello');
    h.fireDone('test-session', 'Hi there');
    await flush();
    await flush();

    expect(h.electron.generateTitle).not.toHaveBeenCalled();
    expect(mockedSessionState().renameSession).not.toHaveBeenCalled();
  });

  it('skips the rename when both the AI title and the heuristic fallback are "New Chat"', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('New Chat');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat')];

    await useChatStore.getState().sendMessage('Hi');
    h.fireDone('test-session', ''); // empty response → heuristic also resolves to 'New Chat'
    await flush();

    expect(mockedSessionState().renameSession).not.toHaveBeenCalled();
  });

  it('promotes the pending session to active when the user is still on it when it finishes', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('P', 'New Chat')];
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
    ss.sessions = [makeSession('P', 'New Chat'), makeSession('S', 'Other Chat')];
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

describe('generateTitleWithAI', () => {
  it('calls window.electron.generateTitle with correct params', async () => {
    const mockGenerateTitle = vi.fn().mockResolvedValue('Test Title');
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: mockGenerateTitle,
    } as unknown as LRDChatAPI;

    const title = await generateTitleWithAI('Hello world', 'An answer about hello world', 'http://localhost:1234/v1', 'test-model');

    expect(mockGenerateTitle).toHaveBeenCalledWith({
      userMessage: 'Hello world',
      aiResponse: 'An answer about hello world',
      apiEndpoint: 'http://localhost:1234/v1',
      model: 'test-model',
      systemPrompt: undefined,
      temperature: 0.3,
      maxTokens: undefined,
    });
    expect(title).toBe('Test Title');
  });

  it('returns null on failure', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: vi.fn().mockRejectedValue(new Error('API error')),
    } as unknown as LRDChatAPI;
    const title = await generateTitleWithAI('Hello world', 'An answer about hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });

  it('returns null when the title is too short', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: vi.fn().mockResolvedValue('X'),
    } as unknown as LRDChatAPI;
    const title = await generateTitleWithAI('Hello world', 'An answer about hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });

  it('returns null when electron is not available', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = undefined;
    const title = await generateTitleWithAI('Hello world', 'An answer about hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });
});

describe('generateSessionTitle (heuristic on the user message)', () => {
  it('keeps the first words of a question', async () => {
    const title = await generateSessionTitle('What is the capital of France?');
    expect(title).toBe('What is the capital of');
    expect(title).not.toBe('New Chat');
  });

  it('keeps the first words of an imperative command', async () => {
    const title = await generateSessionTitle('Write a Python function to sort a list');
    expect(title).toBe('Write a Python function to sort');
    expect(title).not.toBe('New Chat');
  });

  it('keeps the first meaningful phrase of a general message', async () => {
    const title = await generateSessionTitle('Tell me about it');
    expect(title).toBe('Tell me about it');
  });

  it('isTooShortOrGeneric should identify generic titles', () => {
    expect(isTooShortOrGeneric('New Chat')).toBe(true);
    expect(isTooShortOrGeneric('chat')).toBe(true);
    expect(isTooShortOrGeneric('help')).toBe(true);
    expect(isTooShortOrGeneric('hello')).toBe(true);
    expect(isTooShortOrGeneric('hi')).toBe(true);
    expect(isTooShortOrGeneric('hey')).toBe(true);
    expect(isTooShortOrGeneric('What is the capital of France')).toBe(false);
    expect(isTooShortOrGeneric('Write a function')).toBe(false);
  });
});

describe('Chat Store — per-request model persistence', () => {
  it('active done — the model from stream-done is persisted on the assistant message', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Hello');
    h.fireChunk('test-session', ' back');
    await flush();

    h.fireDone('test-session', 'Hello back', 'served-model');
    await flush();

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].model).toBe('served-model');
  });

  it('active done — no model in the payload → nothing persisted (legacy-safe)', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireDone('test-session', 'Hi');
    await flush();

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].model).toBeUndefined();
  });

  it('abort without a configured model — the partial response is persisted with DEFAULT_MODEL', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await flush();

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('Partial');
    expect(assistants[0].model).toBe(DEFAULT_MODEL);
  });

  it('abort with a configured model — the partial response is persisted with the configured model', async () => {
    const settings = mockedSettings();
    settings.selectedModel = 'm1';
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Hello');

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].model).toBe('m1');
  });

  it('background done — the direct DB write carries the model from stream-done', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';

    const pA = useChatStore.getState().sendMessage('message for A');
    await flush();
    ss.activeSessionId = 'B';

    // A completes in the background
    h.fireChunk('A', 'a1');
    h.fireDone('A', 'a1', 'served-model');
    await pA;

    const aAssistants = assistantCalls().filter((m) => m.sessionId === 'A');
    expect(aAssistants).toHaveLength(1);
    expect(aAssistants[0].content).toBe('a1');
    expect(aAssistants[0].model).toBe('served-model');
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
    expect(assistantCalls()[0].content).toBe('The answer is 42.');
  });

  it('Stop mid-tool-call persists the chip as error, not stuck "calling" forever', async () => {
    const h = createStreamMock();
    await useChatStore.getState().sendMessage('Read the file');

    h.fireToolCall('test-session', { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo' }, 0);
    // No matching fireToolResult — the call was still in flight when stopped.
    expect(toolBlocks(requireTurn('test-session'))[0].status).toBe('calling');

    useChatStore.getState().stopGeneration();
    await flush();

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].toolCalls).toHaveLength(1);
    expect(assistants[0].toolCalls?.[0]).toMatchObject({ callId: 'c1', status: 'error' });
    expect(assistants[0].toolCalls?.[0].error).toBeTruthy();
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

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
import * as db from '../db/client';
import type { Session, Message, LRDChatAPI, BackgroundGenerationToast, PendingResponseEntry, FileData, PrepareAttachmentsRequest } from '../types';

vi.mock('../db/client', () => {
  const store: Map<string, Omit<Message, 'createdAt'>[]> = new Map();
  return {
    getMessages: vi.fn((sessionId: string) => Promise.resolve([...(store.get(sessionId) || [])])),
    addMessage: vi.fn((msg: Omit<Message, 'createdAt'>) => {
      const arr = store.get(msg.sessionId) || [];
      arr.push(msg);
      store.set(msg.sessionId, arr);
      return Promise.resolve({ ...msg, createdAt: Date.now() });
    }),
    addAttachment: vi.fn((messageId: string, file: { name: string; mimeType: string; data: Uint8Array }) =>
      Promise.resolve({
        id: `att-${messageId}-${file.name}`,
        messageId,
        filename: file.name,
        mimeType: file.mimeType,
        size: file.data.length,
      }),
    ),
    getFile: vi.fn(() => Promise.resolve(null)),
    renameSession: vi.fn(() => Promise.resolve()),
    __reset: () => { store.clear(); },
  };
});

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
  };
  return {
    useSessionStore: {
      getState: () => sessionState,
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
 * Stream-callback harness — deterministic per-session event driving.
 * Mirrors the main-process event contract (each payload carries sessionId).
 */
const createStreamMock = () => {
  const chunkCbs: Array<(d: { sessionId: string; chunk: string }) => void> = [];
  const doneCbs: Array<(d: { sessionId: string; content: string; model?: string }) => void> = [];
  const errorCbs: Array<(d: { sessionId: string; error: string }) => void> = [];
  const thinkingCbs: Array<(d: { sessionId: string }) => void> = [];
  const thinkingDoneCbs: Array<(d: { sessionId: string }) => void> = [];
  type ToolCallData = {
    sessionId: string;
    callId: string;
    toolName: string;
    serverName: string;
    status: 'calling' | 'done' | 'error';
    result?: string;
    error?: string;
  };
  const toolCallCbs: Array<(d: ToolCallData) => void> = [];
  const toolResultCbs: Array<(d: ToolCallData) => void> = [];

  const electron = {
    streamMessage: vi.fn(),
    prepareAttachments: vi.fn(async (req: PrepareAttachmentsRequest) => req.ids.map((id) => ({ id }))),
    getPathForFile: vi.fn(() => '/Users/b/Downloads/from-picker'),
    abortStream: vi.fn(),
    generateTitle: vi.fn().mockResolvedValue('AI Title'),
    onStreamChunk: (cb: (d: { sessionId: string; chunk: string }) => void) => {
      chunkCbs.push(cb);
      return vi.fn();
    },
    onStreamDone: (cb: (d: { sessionId: string; content: string; model?: string }) => void) => {
      doneCbs.push(cb);
      return vi.fn();
    },
    onStreamError: (cb: (d: { sessionId: string; error: string }) => void) => {
      errorCbs.push(cb);
      return vi.fn();
    },
    onStreamThinking: (cb: (d: { sessionId: string }) => void) => {
      thinkingCbs.push(cb);
      return vi.fn();
    },
    onStreamThinkingDone: (cb: (d: { sessionId: string }) => void) => {
      thinkingDoneCbs.push(cb);
      return vi.fn();
    },
    onStreamToolCall: (cb: (d: ToolCallData) => void) => {
      toolCallCbs.push(cb);
      return vi.fn();
    },
    onStreamToolResult: (cb: (d: ToolCallData) => void) => {
      toolResultCbs.push(cb);
      return vi.fn();
    },
  };

  (window as unknown as { electron?: LRDChatAPI }).electron = electron as unknown as LRDChatAPI;

  return {
    electron,
    fireChunk: (sessionId: string, chunk: string) => chunkCbs.forEach((cb) => cb({ sessionId, chunk })),
    fireDone: (sessionId: string, content: string, model?: string) => doneCbs.forEach((cb) => cb({ sessionId, content, model })),
    fireError: (sessionId: string, error: string) => errorCbs.forEach((cb) => cb({ sessionId, error })),
    fireToolCall: (data: ToolCallData) => toolCallCbs.forEach((cb) => cb(data)),
    fireToolResult: (data: ToolCallData) => toolResultCbs.forEach((cb) => cb(data)),
  };
};

const assistantCalls = () =>
  vi.mocked(db.addMessage).mock.calls.filter((c) => c[0].role === 'assistant').map((c) => c[0]);
const systemCalls = () =>
  vi.mocked(db.addMessage).mock.calls.filter((c) => c[0].role === 'system').map((c) => c[0]);

// ── Tests ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  (vi.mocked(db) as unknown as { __reset?: () => void }).__reset?.();
  const ss = mockedSessionState();
  ss.activeSessionId = 'test-session';
  ss.pendingSessionId = null;
  ss.sessions = [makeSession('test-session', 'My Chat')];
  const settings = mockedSettings();
  settings.selectedModel = '';
  useChatStore.setState({
    messages: [],
    isLoading: false,
    isThinking: false,
    streamingText: '',
    generatingSessions: new Map(),
    pendingResponses: new Map(),
    backgroundGenerationToast: null,
    toolCalls: [],
  });
});

describe('Chat Store — state defaults', () => {
  it('generatingSessions defaults to an empty Map', () => {
    expect(useChatStore.getState().generatingSessions).toBeInstanceOf(Map);
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
  });

  it('pendingResponses defaults to an empty Map', () => {
    expect(useChatStore.getState().pendingResponses).toBeInstanceOf(Map);
    expect(useChatStore.getState().pendingResponses.size).toBe(0);
  });

  it('backgroundGenerationToast defaults to null', () => {
    expect(useChatStore.getState().backgroundGenerationToast).toBeNull();
  });

});

describe('Chat Store — sendMessage', () => {
  it('persists the user message and registers a generatingSessions entry {abortController, startedAt}', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello there');
    await flush();

    const entry = useChatStore.getState().generatingSessions.get('test-session');
    expect(entry).toBeDefined();
    expect(entry?.abortController).toBeInstanceOf(AbortController);
    expect(entry?.abortController.signal.aborted).toBe(false);
    expect(typeof entry?.startedAt).toBe('number');

    // User message persisted BEFORE the stream starts (D-7 invariant)
    const userCall = vi.mocked(db.addMessage).mock.calls.find((c) => c[0].role === 'user');
    expect(userCall?.[0]).toMatchObject({ sessionId: 'test-session', role: 'user', content: 'Hello there' });

    // Stream fired with the session's own endpoint (F-06 payload) + context window
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello there' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
    );

    h.fireDone('test-session', 'Hi!');
    await p;
  });

  it('completes on done — assistant persisted exactly once, entry removed, display reset', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireChunk('test-session', 'Hello');
    h.fireChunk('test-session', ' back');
    await flush();
    expect(useChatStore.getState().streamingText).toBe('Hello back');

    h.fireDone('test-session', 'Hello back');
    const result = await p;

    expect(useChatStore.getState().generatingSessions.size).toBe(0);
    expect(result?.role).toBe('assistant');
    expect(result?.content).toBe('Hello back');
    expect(useChatStore.getState().isLoading).toBe(false);
    expect(useChatStore.getState().streamingText).toBe('');

    // I3 — exactly one assistant write (the active-session post-path)
    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ role: 'assistant', content: 'Hello back', sessionId: 'test-session' });
  });

  it('does NOT add a stopped marker on normal completion', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    h.fireDone('test-session', 'Hi');
    await p;
    expect(systemCalls()).toHaveLength(0);
  });

  it('settles the error outcome — [Generation failed] persisted, no plain assistant message', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireError('test-session', 'Connection lost');
    const result = await p;

    expect(result?.content).toBe(''); // informational return on error
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
    expect(useChatStore.getState().isLoading).toBe(false);

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('[Generation failed: Connection lost]');
    expect(systemCalls()).toHaveLength(0);
  });

  it('empty content — no persistence, no stream, no generating entry', async () => {
    const h = createStreamMock();
    const result = await useChatStore.getState().sendMessage('   ');
    expect(result).toBeUndefined();
    expect(vi.mocked(db.addMessage)).not.toHaveBeenCalled();
    expect(h.electron.streamMessage).not.toHaveBeenCalled();
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
  });

  it('reuses the pending session when no active session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('pending-1', 'New Chat'), makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = 'pending-1';

    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    expect(ss.createSession).not.toHaveBeenCalled();
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'pending-1',
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
    );
    h.fireDone('pending-1', 'Hi');
    await p;
  });

  it('creates a "New Chat" session when no active or pending session exists', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('other', 'Other')];
    ss.activeSessionId = null;
    ss.pendingSessionId = null;
    ss.createSession.mockImplementation(async () => {
      const s = makeSession('created-1', 'New Chat');
      ss.sessions = [s, ...ss.sessions]; // createSession appends to the session list (real-store behavior)
      return s;
    });

    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    expect(ss.createSession).toHaveBeenCalledWith('New Chat', '', '');
    expect(ss.setPendingSessionId).toHaveBeenCalledWith('created-1');
    expect(ss.switchSession).toHaveBeenCalledWith('created-1');
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'created-1',
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
    );
    h.fireDone('created-1', 'Hi');
    await p;
  });

  it('sends full persisted history as windowed messages', async () => {
    const h = createStreamMock();
    vi.mocked(db.getMessages).mockImplementationOnce(
      () =>
        Promise.resolve([
          { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'u1', createdAt: 1 },
          { id: 'm2', sessionId: 'test-session', role: 'assistant' as const, content: 'a1', createdAt: 2 },
          { id: 'm3', sessionId: 'test-session', role: 'user' as const, content: 'u2', createdAt: 3 },
        ]),
    );

    const p = useChatStore.getState().sendMessage('u2');
    await flush();

    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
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
    );
    h.fireDone('test-session', 'a2');
    await p;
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
    vi.mocked(db.getMessages).mockImplementationOnce(() => Promise.resolve(history));

    const p = useChatStore.getState().sendMessage('turn3');
    await flush();

    const calls = vi.mocked(h.electron.streamMessage).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    const messages = calls[0][1] as Array<{ role: string; content: string }>;
    expect(messages[0].role).toBe('system');
    expect(messages.some((m) => m.content.includes('turn1 '))).toBe(false);
    expect(messages.length).toBeLessThan(history.length + 1);

    h.fireDone('test-session', 'a3');
    await p;
  });

  it('excludes system-role DB markers from the payload', async () => {
    const h = createStreamMock();
    vi.mocked(db.getMessages).mockImplementationOnce(
      () =>
        Promise.resolve([
          { id: 'm1', sessionId: 'test-session', role: 'user' as const, content: 'u1', createdAt: 1 },
          { id: 'm2', sessionId: 'test-session', role: 'system' as const, content: '⏹ Generation stopped', createdAt: 2 },
          { id: 'm3', sessionId: 'test-session', role: 'assistant' as const, content: 'a1', createdAt: 3 },
          { id: 'm4', sessionId: 'test-session', role: 'user' as const, content: 'u2', createdAt: 4 },
        ]),
    );

    const p = useChatStore.getState().sendMessage('u2');
    await flush();

    const calls = vi.mocked(h.electron.streamMessage).mock.calls;
    const messages = calls[0][1] as Array<{ role: string; content: string }>;
    expect(messages.filter((m) => m.content === '⏹ Generation stopped')).toHaveLength(0);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toBe('You are helpful');

    h.fireDone('test-session', 'a2');
    await p;
  });

  it('falls back to the single current user message when db.getMessages rejects', async () => {
    const h = createStreamMock();
    vi.mocked(db.getMessages).mockImplementationOnce(
      () => Promise.reject(new Error('DB error')),
    );

    const p = useChatStore.getState().sendMessage('Hello fallback');
    await flush();

    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
      [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello fallback' },
      ],
      'http://localhost:1234/v1',
      0.7,
      4096,
      '',
      '','openai',
    );
    h.fireDone('test-session', 'Hi');
    await p;
  });
});

describe('Chat Store — attachments to the model', () => {
  it('sends image attachments as image_url content parts', async () => {
    const h = createStreamMock();
    const png: FileData = { name: 'cat.png', mimeType: 'image/png', data: new TextEncoder().encode('imgdata') };

    const p = useChatStore.getState().sendMessage('describe it', [png]);
    await flush();

    expect(vi.mocked(db.addAttachment)).toHaveBeenCalledWith(expect.any(String), png);
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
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
    );

    h.fireDone('test-session', 'A cat');
    await p;
  });

  it('sends text-file attachments as embedded text content parts', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('hello file') };

    const p = useChatStore.getState().sendMessage('read this', [txt]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    expect(messages[0]).toEqual({ role: 'system', content: 'You are helpful' });
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[0]).toEqual({ type: 'text', text: 'read this' });
    expect(parts[1].text).toContain('notes.txt');
    expect(parts[1].text).toContain('hello file');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('asks the main process about every attachment in the session, once', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('summarize', [pdf]);
    await flush();

    expect(h.electron.prepareAttachments).toHaveBeenCalledTimes(1);
    const req = h.electron.prepareAttachments.mock.calls[0][0];
    expect(req.ids).toContain('att-' + req.ids[0].slice(4));
    expect(req.exposeLocalPaths).toBe(true);

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('threads extracted text into the outgoing request', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, extractedText: 'THE CONTRACT BODY', extractedBy: 'tika__Extract' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('summarize', [pdf]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('THE CONTRACT BODY');
    expect(parts[1].text).not.toContain('On disk at:');

    h.fireDone('test-session', 'ok');
    await p;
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

    const p = useChatStore.getState().sendMessage('Podsumuj', [pdf]);
    await flush();

    // Pre-processing runs before the stream opens, so it never passes through
    // the agentic loop that emits the chips — without this the user sees no
    // sign that their document went through Tika.
    const chips = useChatStore.getState().toolCalls;
    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({
      toolName: 'Extract_Text_from_Document',
      serverName: 'Tika',
      status: 'done',
    });

    h.fireDone('test-session', 'ok');
    await p;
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

    const p = useChatStore.getState().sendMessage('Podsumuj', [pdf]);
    await flush();

    expect(useChatStore.getState().toolCalls[0]).toMatchObject({
      status: 'error',
      error: 'tika exploded',
    });

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('shows no chip when no tool was involved', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('Podsumuj', [pdf]);
    await flush();

    expect(useChatStore.getState().toolCalls).toHaveLength(0);

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('threads the on-disk path through when nothing could read the file', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockImplementationOnce(async (req: PrepareAttachmentsRequest) =>
      req.ids.map((id) => ({ id, localPath: '/Users/b/Downloads/doc.pdf' })),
    );
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('summarize', [pdf]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(parts[1].text).toContain('On disk at: /Users/b/Downloads/doc.pdf');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('still sends when preparation fails outright', async () => {
    const h = createStreamMock();
    h.electron.prepareAttachments.mockRejectedValueOnce(new Error('main process gone'));
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('summarize', [pdf]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // Degraded to the plain placeholder — never a dropped attachment.
    expect(parts[1].text).toContain('doc.pdf');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('still represents a file whose DB row failed to persist', async () => {
    const h = createStreamMock();
    const txt: FileData = { name: 'notes.txt', mimeType: 'text/plain', data: new TextEncoder().encode('body') };
    vi.mocked(db.addAttachment).mockRejectedValueOnce(new Error('disk full'));

    const p = useChatStore.getState().sendMessage('read this', [txt]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    // A swallowed persist error must not turn into a dropped attachment.
    expect(parts[1].text).toContain('notes.txt');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('sends an attachment with no accompanying text', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'only.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') };

    const p = useChatStore.getState().sendMessage('', [pdf]);
    await flush();

    expect(h.electron.streamMessage).toHaveBeenCalled();
    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[messages.length - 1].content as Array<{ type: string; text: string }>;
    expect(parts[0].text).toContain('only.pdf');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('announces an unreadable binary instead of silently dropping it', async () => {
    const h = createStreamMock();
    const pdf: FileData = { name: 'doc.pdf', mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF-1.4') };

    const p = useChatStore.getState().sendMessage('summarize', [pdf]);
    await flush();

    const [, messages] = h.electron.streamMessage.mock.calls[0];
    const parts = messages[1].content as Array<{ type: string; text: string }>;
    expect(Array.isArray(parts)).toBe(true);
    expect(parts[0]).toEqual({ type: 'text', text: 'summarize' });
    // The model must be told a file arrived — the old behaviour dropped it and
    // the model answered "I received no attachment".
    expect(parts[1].text).toContain('doc.pdf');
    expect(parts[1].text).toContain('application/pdf');

    h.fireDone('test-session', 'ok');
    await p;
  });

  it('resends prior turns attachments as content parts (blobs via db.getFile)', async () => {
    const h = createStreamMock();
    const imgMeta = { id: 'att-1', messageId: 'm1', filename: 'old.png', mimeType: 'image/png', size: 7 };
    await db.addMessage({ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old question', attachments: [imgMeta] });
    await db.addMessage({ id: 'm2', sessionId: 'test-session', role: 'assistant', content: 'old answer' });
    vi.mocked(db.getFile).mockImplementationOnce(async () => ({
      data: new TextEncoder().encode('old-img'),
      mime: 'image/png',
    }));

    const p = useChatStore.getState().sendMessage('new question');
    await flush();

    expect(db.getFile).toHaveBeenCalledWith('att-1');
    expect(h.electron.streamMessage).toHaveBeenCalledWith(
      'test-session',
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
    );

    h.fireDone('test-session', 'ok');
    await p;
  });
});

describe('Chat Store — concurrency (2 sessions)', () => {
  it('both sessions generate concurrently; chunks route only to the active one', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';

    const pA = useChatStore.getState().sendMessage('message for A');
    await flush();
    ss.activeSessionId = 'B';
    const pB = useChatStore.getState().sendMessage('message for B');
    await flush();

    const gs = useChatStore.getState().generatingSessions;
    expect(gs.size).toBe(2);
    expect(gs.get('A')?.abortController.signal.aborted).toBe(false);
    expect(gs.get('B')?.abortController.signal.aborted).toBe(false);

    h.fireChunk('A', 'a1');
    h.fireChunk('B', 'b1');
    await flush();
    // Only the ACTIVE session (B) renders — A's chunk is caller-accumulated only.
    expect(useChatStore.getState().streamingText).toBe('b1');

    // A completes in the background
    h.fireDone('A', 'a1');
    await pA;
    expect(useChatStore.getState().generatingSessions.has('A')).toBe(false);
    expect(useChatStore.getState().generatingSessions.has('B')).toBe(true);

    // A persisted directly (background path) + pending indicator + toast
    const aAssistants = assistantCalls().filter((m) => m.sessionId === 'A');
    expect(aAssistants).toHaveLength(1);
    expect(aAssistants[0].content).toBe('a1');
    const pendingEntry = useChatStore.getState().pendingResponses.get('A');
    expect(pendingEntry).toBeDefined();
    expect(pendingEntry?.chunks).toEqual(['a1']);
    expect(typeof pendingEntry?.createdAt).toBe('number');
    expect(useChatStore.getState().backgroundGenerationToast).toMatchObject({
      open: true,
      sessionId: 'A',
      sessionName: 'Chat A',
      isError: false,
    });

    // B completes while active
    h.fireDone('B', 'b1');
    await pB;
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
    const bAssistants = assistantCalls().filter((m) => m.sessionId === 'B');
    expect(bAssistants).toHaveLength(1);
  });

  it('background error — error toast raised, [Generation failed] persisted for that session only', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';

    const pA = useChatStore.getState().sendMessage('message for A');
    await flush();
    ss.activeSessionId = 'B';

    h.fireError('A', 'boom');
    const resultA = await pA;
    expect(resultA?.content).toBe('');
    expect(useChatStore.getState().generatingSessions.has('A')).toBe(false);

    expect(useChatStore.getState().backgroundGenerationToast).toMatchObject({
      open: true,
      sessionId: 'A',
      sessionName: 'Chat A',
      isError: true,
      content: 'boom',
    });
    expect(useChatStore.getState().backgroundGenerationToast?.createdAt).toBeTypeOf('number');

    const aAssistants = assistantCalls().filter((m) => m.sessionId === 'A');
    expect(aAssistants).toHaveLength(1);
    expect(aAssistants[0].content).toBe('[Generation failed: boom]');
  });
});

describe('Chat Store — stream helpers (guard drops non-generating sessions)', () => {
  it('handleStreamChunk ignores a non-generating session — no state change', () => {
    const before = useChatStore.getState();
    const chunks: string[] = [];
    useChatStore.getState().handleStreamChunk({
      sessionId: 'ghost',
      chunk: 'x',
      chunks,
      activeSessionId: 'test-session',
    });
    expect(useChatStore.getState().streamingText).toBe(before.streamingText);
    expect(chunks).toEqual([]);
    expect(vi.mocked(db.addMessage)).not.toHaveBeenCalled();
  });

  it('handleStreamDone ignores a non-generating session — no persist, no toast', () => {
    useChatStore.getState().handleStreamDone({
      sessionId: 'ghost',
      content: 'x',
      activeSessionId: 'test-session',
      chunks: ['x'],
    });
    expect(vi.mocked(db.addMessage)).not.toHaveBeenCalled();
    expect(useChatStore.getState().backgroundGenerationToast).toBeNull();
    expect(useChatStore.getState().pendingResponses.size).toBe(0);
  });

  it('handleStreamError ignores a non-generating session — no persist, no toast', () => {
    useChatStore.getState().handleStreamError({
      sessionId: 'ghost',
      error: 'boom',
      activeSessionId: 'test-session',
    });
    expect(vi.mocked(db.addMessage)).not.toHaveBeenCalled();
    expect(useChatStore.getState().backgroundGenerationToast).toBeNull();
  });

  it('handleStreamError on a generating session triggers checkBackendConnection (fire-and-forget)', async () => {
    const settings = mockedSettings();
    settings.checkBackendConnection.mockClear();
    settings.checkBackendConnection.mockResolvedValue(undefined);

    // Register a generating session so the guard passes
    useChatStore.setState({
      generatingSessions: new Map([['test-session', { abortController: new AbortController(), startedAt: Date.now() }]]),
    });

    useChatStore.getState().handleStreamError({
      sessionId: 'test-session',
      error: 'Backend unreachable',
      activeSessionId: 'test-session',
    });

    // Allow the fire-and-forget promise to resolve
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(settings.checkBackendConnection).toHaveBeenCalledTimes(1);
  });

  it('handleStreamError on a non-generating session does NOT trigger checkBackendConnection', async () => {
    const settings = mockedSettings();
    settings.checkBackendConnection.mockClear();
    settings.checkBackendConnection.mockResolvedValue(undefined);

    // No generating sessions
    useChatStore.setState({ generatingSessions: new Map() });

    useChatStore.getState().handleStreamError({
      sessionId: 'ghost',
      error: 'boom',
      activeSessionId: 'test-session',
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(settings.checkBackendConnection).not.toHaveBeenCalled();
  });
});

describe('Chat Store — abort', () => {
  it('stopGeneration() aborts the active generating session — partial + marker persisted', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await p;

    expect(h.electron.abortStream).toHaveBeenCalledWith('test-session');
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
    expect(useChatStore.getState().isLoading).toBe(false);

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('Partial');
    expect(systemCalls()).toHaveLength(1);
    expect(systemCalls()[0].content).toBe('⏹ Generation stopped');
  });

  it('abortSession(B) aborts only B — A continues generating', async () => {
    const h = createStreamMock();
    const ss = mockedSessionState();
    ss.sessions = [makeSession('A', 'Chat A'), makeSession('B', 'Chat B')];
    ss.activeSessionId = 'A';
    const pA = useChatStore.getState().sendMessage('message for A');
    await flush();
    ss.activeSessionId = 'B';
    const pB = useChatStore.getState().sendMessage('message for B');
    await flush();
    expect(useChatStore.getState().generatingSessions.size).toBe(2);

    useChatStore.getState().abortSession('B');

    // A untouched
    const aEntry = useChatStore.getState().generatingSessions.get('A');
    expect(aEntry).toBeDefined();
    expect(aEntry?.abortController.signal.aborted).toBe(false);
    // B removed + IPC abort for B only
    expect(useChatStore.getState().generatingSessions.has('B')).toBe(false);
    expect(h.electron.abortStream).toHaveBeenCalledTimes(1);
    expect(h.electron.abortStream).toHaveBeenCalledWith('B');

    await pB; // B's race settled via abortPromise
    // A still completes normally afterwards
    h.fireDone('A', 'A done');
    await pA;
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
  });

  it('abortSession on a non-generating session is a no-op (no IPC, no state change, no throw)', () => {
    const h = createStreamMock();
    const generatingBefore = useChatStore.getState().generatingSessions;
    useChatStore.getState().abortSession('ghost');
    expect(h.electron.abortStream).not.toHaveBeenCalled();
    expect(useChatStore.getState().generatingSessions).toBe(generatingBefore);
    expect(useChatStore.getState().generatingSessions.size).toBe(0);
  });

  it('abort after the session was deleted — no orphaned persistence', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    h.fireChunk('test-session', 'Partial');
    await flush();

    // deleteSession removed the session (it also aborts; simulate the post-state)
    mockedSessionState().sessions = [];
    useChatStore.getState().stopGeneration();
    await p;

    // Only the user message was ever written — no partial, no marker
    expect(assistantCalls()).toHaveLength(0);
    expect(systemCalls()).toHaveLength(0);
  });
});

describe('Chat Store — clearChat (F-04: display state only)', () => {
  it('clears display state — generation state is untouched', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['other', { chunks: [], messageId: 'm1', createdAt: Date.now() }],
    ]);
    const toast: BackgroundGenerationToast = {
      open: true,
      sessionId: 'other',
      sessionName: 'Other',
      createdAt: Date.now(),
    };
    useChatStore.setState({
      messages: [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'x', createdAt: 1 }],
      streamingText: 'partial',
      isThinking: true,
      isLoading: true,
      generatingSessions: new Map([['other', { abortController: new AbortController(), startedAt: 1 }]]),
      pendingResponses: pending,
      backgroundGenerationToast: toast,
    });

    useChatStore.getState().clearChat();

    expect(useChatStore.getState().messages).toEqual([]);
    expect(useChatStore.getState().streamingText).toBe('');
    expect(useChatStore.getState().isThinking).toBe(false);
    expect(useChatStore.getState().isLoading).toBe(false);
    // Generation state untouched
    expect(useChatStore.getState().generatingSessions.size).toBe(1);
    expect(useChatStore.getState().pendingResponses).toBe(pending);
    expect(useChatStore.getState().backgroundGenerationToast).toBe(toast);
  });
});

describe('Chat Store — setters', () => {
  it('setStreamingText updates state', () => {
    useChatStore.getState().setStreamingText('Streaming...');
    expect(useChatStore.getState().streamingText).toBe('Streaming...');
  });

  it('setIsLoading updates state', () => {
    useChatStore.getState().setIsLoading(true);
    expect(useChatStore.getState().isLoading).toBe(true);
  });

  it('setIsThinking updates state', () => {
    useChatStore.getState().setIsThinking(true);
    expect(useChatStore.getState().isThinking).toBe(true);
    useChatStore.getState().setIsThinking(false);
    expect(useChatStore.getState().isThinking).toBe(false);
  });

  it('setBackgroundGenerationToast updates state', () => {
    const toast: BackgroundGenerationToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'S1',
      createdAt: Date.now(),
    };
    useChatStore.getState().setBackgroundGenerationToast(toast);
    expect(useChatStore.getState().backgroundGenerationToast).toBe(toast);
    useChatStore.getState().setBackgroundGenerationToast(null);
    expect(useChatStore.getState().backgroundGenerationToast).toBeNull();
  });
});

describe('Chat Store — messages', () => {
  it('loadMessages sets messages from the DB', async () => {
    const msgs: Message[] = [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old', createdAt: 1 }];
    vi.mocked(db.getMessages).mockResolvedValue(msgs);
    await useChatStore.getState().loadMessages('test-session');
    expect(useChatStore.getState().messages).toEqual(msgs);
  });

  it('loadMessages discards a stale result when the active session changed in flight', async () => {
    const msgs: Message[] = [{ id: 'm1', sessionId: 'test-session', role: 'user', content: 'old', createdAt: 1 }];
    vi.mocked(db.getMessages).mockResolvedValue(msgs);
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
    expect(vi.mocked(db.addMessage)).toHaveBeenCalledTimes(1);
    expect(useChatStore.getState().messages).toHaveLength(1);
    expect(useChatStore.getState().messages[0].content).toBe('Hello');
    expect(msg.content).toBe('Hello');
  });
});

describe('Chat Store — title generation on completion', () => {
  it('renames a "New Chat" session with the AI title on successful completion', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('My Title');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat')];

    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    h.fireDone('test-session', 'Hi there');
    await p;

    await vi.waitFor(() => {
      expect(mockedSessionState().renameSession).toHaveBeenCalledWith('test-session', 'My Title');
    });
  });

  it('also renames numbered "New Chat #1" sessions on completion (D-5)', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('Numbered Title');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat #1')];

    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    h.fireDone('test-session', 'Hi there');
    await p;

    await vi.waitFor(() => {
      expect(mockedSessionState().renameSession).toHaveBeenCalledWith('test-session', 'Numbered Title');
    });
  });

  it('does NOT rename a session with a custom (renamed) name', async () => {
    const h = createStreamMock();
    mockedSessionState().sessions = [makeSession('test-session', 'My Custom Name')];

    const p = useChatStore.getState().sendMessage('Hello');
    await flush();
    h.fireDone('test-session', 'Hi there');
    await p;
    await flush();

    expect(h.electron.generateTitle).not.toHaveBeenCalled();
    expect(mockedSessionState().renameSession).not.toHaveBeenCalled();
  });

  it('skips the rename when both the AI title and the heuristic fallback are "New Chat"', async () => {
    const h = createStreamMock();
    h.electron.generateTitle.mockResolvedValue('New Chat');
    mockedSessionState().sessions = [makeSession('test-session', 'New Chat')];

    const p = useChatStore.getState().sendMessage('Hi');
    await flush();
    h.fireDone('test-session', ''); // empty response → heuristic also resolves to 'New Chat'
    await p;
    await flush();

    expect(mockedSessionState().renameSession).not.toHaveBeenCalled();
  });
});

describe('autoResolveIndicators (pure TTL check)', () => {
  const now = 1_000_000_000_000;
  const TOL = 6 * 60 * 1000; // past the 5-min TTL

  it('removes stale pendingResponses and keeps fresh ones', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['stale', { chunks: [], messageId: 'm1', createdAt: now - TOL }],
      ['fresh', { chunks: [], messageId: 'm2', createdAt: now - 10 * 1000 }],
    ]);
    const update = autoResolveIndicators({ pendingResponses: pending, backgroundGenerationToast: null }, now);
    expect(update.pendingResponses?.size).toBe(1);
    expect(update.pendingResponses?.has('fresh')).toBe(true);
    expect(update.pendingResponses?.has('stale')).toBe(false);
  });

  it('clears a stale background toast', () => {
    const toast: BackgroundGenerationToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'S1',
      createdAt: now - TOL,
    };
    const update = autoResolveIndicators({ pendingResponses: new Map(), backgroundGenerationToast: toast }, now);
    expect(update.backgroundGenerationToast).toBeNull();
  });

  it('returns no update when everything is fresh', () => {
    const toast: BackgroundGenerationToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'S1',
      createdAt: now - 1000,
    };
    const pending = new Map<string, PendingResponseEntry>([
      ['s1', { chunks: [], messageId: 'm1', createdAt: now - 1000 }],
    ]);
    const update = autoResolveIndicators({ pendingResponses: pending, backgroundGenerationToast: toast }, now);
    expect(Object.keys(update)).toHaveLength(0);
  });
});

describe('generateTitleWithAI', () => {
  it('calls window.electron.generateTitle with correct params', async () => {
    const mockGenerateTitle = vi.fn().mockResolvedValue('Test Title');
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: mockGenerateTitle,
    } as unknown as LRDChatAPI;

    const title = await generateTitleWithAI('Hello world', 'http://localhost:1234/v1', 'test-model');

    expect(mockGenerateTitle).toHaveBeenCalledWith({
      userMessage: 'Hello world',
      apiEndpoint: 'http://localhost:1234/v1',
      model: 'test-model',
      systemPrompt: undefined,
      temperature: 0.3,
      maxTokens: 30,
    });
    expect(title).toBe('Test Title');
  });

  it('returns null on failure', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: vi.fn().mockRejectedValue(new Error('API error')),
    } as unknown as LRDChatAPI;
    const title = await generateTitleWithAI('Hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });

  it('returns null when the title is too short', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = {
      generateTitle: vi.fn().mockResolvedValue('X'),
    } as unknown as LRDChatAPI;
    const title = await generateTitleWithAI('Hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });

  it('returns null when electron is not available', async () => {
    (window as unknown as { electron?: LRDChatAPI }).electron = undefined;
    const title = await generateTitleWithAI('Hello world', 'http://localhost:1234/v1', 'test-model');
    expect(title).toBeNull();
  });
});

describe('Hybrid Title Generation', () => {
  it('should extract key terms from question messages (5 words max)', async () => {
    const title = await generateSessionTitle('What is the capital of France?', 'The capital of France is Paris.', 'http://localhost:1234/v1', '');
    expect(title).toContain('What is the capital of');
    expect(title).not.toBe('New Chat');
  });

  it('should extract action from imperative messages (6 words max)', async () => {
    const title = await generateSessionTitle('Write a Python function to sort a list', 'Here is a Python function...', 'http://localhost:1234/v1', '');
    expect(title).toContain('Write a Python function');
    expect(title).not.toBe('New Chat');
  });

  it('should enrich generic titles with AI response words', async () => {
    const title = await generateSessionTitle('Tell me about it', 'React is a JavaScript library for building user interfaces.', 'http://localhost:1234/v1', '');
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
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireChunk('test-session', 'Hello');
    h.fireChunk('test-session', ' back');
    await flush();

    h.fireDone('test-session', 'Hello back', 'served-model');
    await p;

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].model).toBe('served-model');
  });

  it('active done — no model in the payload → nothing persisted (legacy-safe)', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireDone('test-session', 'Hi');
    await p;

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].model).toBeUndefined();
  });

  it('abort without a configured model — the partial response is persisted with DEFAULT_MODEL', async () => {
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await p;

    const assistants = assistantCalls();
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe('Partial');
    expect(assistants[0].model).toBe(DEFAULT_MODEL);
  });

  it('abort with a configured model — the partial response is persisted with the configured model', async () => {
    const settings = mockedSettings();
    settings.selectedModel = 'm1';
    const h = createStreamMock();
    const p = useChatStore.getState().sendMessage('Hello');
    await flush();

    h.fireChunk('test-session', 'Partial');
    await flush();

    useChatStore.getState().stopGeneration();
    await p;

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


describe('Chat Store — toolCalls (MCP agentic chips)', () => {
  it('handleToolCall appends a new chip for an unknown callId', () => {
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'srv__echo',
      serverName: 'Echo',
      status: 'calling',
    });
    expect(useChatStore.getState().toolCalls).toEqual([
      { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'calling' },
    ]);
  });

  it('handleToolCall updates the existing chip (same callId) instead of duplicating', () => {
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'srv__echo',
      serverName: 'Echo',
      status: 'calling',
    });
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'srv__echo',
      serverName: 'Echo',
      status: 'done',
      result: '42',
    });
    const toolCalls = useChatStore.getState().toolCalls;
    expect(toolCalls).toHaveLength(1);
    expect(toolCalls[0]).toEqual({
      callId: 'c1',
      toolName: 'srv__echo',
      serverName: 'Echo',
      status: 'done',
      result: '42',
    });
  });

  it('keeps multiple independent tool calls in arrival order', () => {
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'a__x',
      serverName: 'A',
      status: 'calling',
    });
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c2',
      toolName: 'b__y',
      serverName: 'B',
      status: 'error',
      error: 'boom',
    });
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'a__x',
      serverName: 'A',
      status: 'done',
      result: 'ok',
    });
    const toolCalls = useChatStore.getState().toolCalls;
    expect(toolCalls.map((tc) => tc.callId)).toEqual(['c1', 'c2']);
    expect(toolCalls[0].status).toBe('done');
    expect(toolCalls[0].result).toBe('ok');
    expect(toolCalls[1].status).toBe('error');
    expect(toolCalls[1].error).toBe('boom');
  });

  it('omits result/error keys when the event carries none', () => {
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'a__x',
      serverName: 'A',
      status: 'calling',
    });
    const [entry] = useChatStore.getState().toolCalls;
    expect(entry).not.toHaveProperty('result');
    expect(entry).not.toHaveProperty('error');
  });

  it('clearToolCalls resets the list', () => {
    useChatStore.getState().handleToolCall({
      sessionId: 'test-session',
      callId: 'c1',
      toolName: 'a__x',
      serverName: 'A',
      status: 'calling',
    });
    useChatStore.getState().clearToolCalls();
    expect(useChatStore.getState().toolCalls).toEqual([]);
  });
});

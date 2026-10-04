import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../types.js';

const mockSessions: Session[] = [];

const mockDb = {
  createSession: vi.fn((session: Omit<Session, 'createdAt' | 'updatedAt'>) => ({
    ...session,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  deleteSession: vi.fn(),
  renameSession: vi.fn(),
  getSession: vi.fn(() => null as Session | null),
  getAllSessions: vi.fn(() => mockSessions),
  reorderSessions: vi.fn(),
  setSessionCategory: vi.fn((sessionId: string, categoryId: string | null) => {
    const session = mockSessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return { ...session, categoryId };
  }),
  searchSessionsByContent: vi.fn(() => [] as Array<{ sessionId: string; matchCount: number; snippet: string | null }>),
};

const mockCentroid = {
  getCategoryMemberCount: vi.fn(() => 0), // well under the cap by default — the fold/unfold path
  getSessionFirstExchangeText: vi.fn(() => null as { userMsg: string; aiMsg: string } | null),
  foldSessionIntoCategoryCentroid: vi.fn(),
  unfoldSessionFromCategoryCentroid: vi.fn(),
  centroidRebuildScheduler: { scheduleRebuild: vi.fn() },
};

const mockResolveEmbeddings = vi.fn(() => null as { key: string; embed: (texts: string[]) => Promise<Float32Array[]> } | null);

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock('../db/db', () => ({
  createSession: mockDb.createSession,
  deleteSession: mockDb.deleteSession,
  renameSession: mockDb.renameSession,
  getSession: mockDb.getSession,
  getAllSessions: mockDb.getAllSessions,
  reorderSessions: mockDb.reorderSessions,
  setSessionCategory: mockDb.setSessionCategory,
}));

vi.mock('../messages/messages.js', () => ({
  searchSessionsByContent: mockDb.searchSessionsByContent,
}));

vi.mock('../classification/categoryCentroid.js', () => ({
  getCategoryMemberCount: mockCentroid.getCategoryMemberCount,
  getSessionFirstExchangeText: mockCentroid.getSessionFirstExchangeText,
  foldSessionIntoCategoryCentroid: mockCentroid.foldSessionIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid: mockCentroid.unfoldSessionFromCategoryCentroid,
  centroidRebuildScheduler: mockCentroid.centroidRebuildScheduler,
}));

vi.mock('../classification/embeddingClassifier.js', () => ({
  sessionEmbeddingText: (userMsg: string, aiMsg: string) => `${userMsg}|${aiMsg}`,
  withE5Prefix: (_key: string, _kind: 'query' | 'passage', texts: string[]) => texts,
}));

vi.mock('../embeddings/embeddings.js', () => ({
  resolveEmbeddings: mockResolveEmbeddings,
}));

const { registerSessionHandlers } = await import('./sessions.js');

describe('Session IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockSessions.length = 0;
    const { ipcMain } = await import('electron');
    ipcHandleMock = ipcMain.handle;
    registerSessionHandlers();
  });

  it('createSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:create'
    )?.[1];

    expect(handler).toBeDefined();

    const result = handler(
      {},
      'Test Session',
      'gpt-4',
      'You are helpful'
    );

    expect(mockDb.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Test Session',
        model: 'gpt-4',
        systemPrompt: 'You are helpful',
      })
    );
    expect(result.name).toBe('Test Session');
    expect(result.model).toBe('gpt-4');
  });

  it('deleteSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:delete'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, 'session-123');

    expect(mockDb.deleteSession).toHaveBeenCalledWith('session-123');
  });

  it('renameSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:rename'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, 'session-123', 'New Name');

    expect(mockDb.renameSession).toHaveBeenCalledWith('session-123', 'New Name');
  });

  it('reorderSessions handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:reorder'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, ['a', 'b', 'c']);

    expect(mockDb.reorderSessions).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('reorderSessions handler wraps db errors', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:reorder'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.reorderSessions.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, ['a'])).toThrow('Failed to reorder sessions:');
  });

  it('session:setCategory handler delegates (sessionId, categoryId) incl. null and returns the session', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:setCategory'
    )?.[1];

    expect(handler).toBeDefined();

    mockSessions.length = 0;
    mockSessions.push({
      id: 'session-123',
      name: 'Test',
      model: 'gpt-4',
      systemPrompt: '',
      categoryId: null,
      createdAt: 1,
      updatedAt: 1,
    });

    const assigned = handler({}, 'session-123', 'cat-1');
    expect(mockDb.setSessionCategory).toHaveBeenCalledWith('session-123', 'cat-1');
    expect(assigned).toEqual(
      expect.objectContaining({ id: 'session-123', categoryId: 'cat-1' }),
    );

    const unassigned = handler({}, 'session-123', null);
    expect(mockDb.setSessionCategory).toHaveBeenCalledWith('session-123', null);
    expect(unassigned).toEqual(
      expect.objectContaining({ id: 'session-123', categoryId: null }),
    );
  });

  it('session:setCategory handler wraps db errors', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:setCategory'
    )?.[1];

    expect(handler).toBeDefined();

    // `mockImplementationOnce`, not `mockImplementation` — the latter would
    // leak this throwing behavior into every later test in this file (vi's
    // `clearAllMocks()` resets call history, not a custom implementation).
    mockDb.setSessionCategory.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, 'session-123', 'cat-1')).toThrow('Failed to set session category:');
  });

  describe('session:setCategory — centroid fold/unfold on move', () => {
    const findHandler = () =>
      ipcHandleMock.mock.calls.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (call: any[]) => call[0] === 'session:setCategory',
      )?.[1];

    const seedSession = (categoryId: string | null) => {
      mockSessions.length = 0;
      const session = { id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '', categoryId, createdAt: 1, updatedAt: 1 };
      mockSessions.push(session);
      mockDb.getSession.mockReturnValue(session);
    };

    const flush = () => new Promise((r) => setTimeout(r, 0));

    it('does nothing extra when no embeddingsConfig is passed', async () => {
      seedSession(null);
      const handler = findHandler();
      handler({}, 's1', 'cat-1');
      await flush();
      expect(mockResolveEmbeddings).not.toHaveBeenCalled();
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('does nothing extra when the category is unchanged (same id)', async () => {
      seedSession('cat-1');
      const handler = findHandler();
      handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();
      expect(mockResolveEmbeddings).not.toHaveBeenCalled();
    });

    it('folds into the destination category only (moving from top level)', async () => {
      seedSession(null);
      const vector = new Float32Array([1, 0]);
      mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });
      const handler = findHandler();

      handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();

      expect(mockCentroid.unfoldSessionFromCategoryCentroid).not.toHaveBeenCalled();
      expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', vector);
    });

    it('unfolds from the source AND folds into the destination when moving between two categories', async () => {
      seedSession('cat-old');
      const vector = new Float32Array([0, 1]);
      mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });
      const handler = findHandler();

      handler({}, 's1', 'cat-new', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();

      expect(mockCentroid.unfoldSessionFromCategoryCentroid).toHaveBeenCalledWith('cat-old', vector);
      expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-new', vector);
    });

    it('unfolds from the source only when moving to top level (null)', async () => {
      seedSession('cat-old');
      const vector = new Float32Array([1, 1]);
      mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });
      const handler = findHandler();

      handler({}, 's1', null, { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();

      expect(mockCentroid.unfoldSessionFromCategoryCentroid).toHaveBeenCalledWith('cat-old', vector);
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('does nothing when no embeddings backend is usable (resolveEmbeddings returns null)', async () => {
      seedSession(null);
      mockResolveEmbeddings.mockReturnValue(null);
      const handler = findHandler();

      handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();

      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('does nothing when the session has no messages yet', async () => {
      seedSession(null);
      mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn() });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue(null);
      const handler = findHandler();

      handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
      await flush();

      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('the move itself is synchronous — the returned session does not wait on the fold/unfold embed call', () => {
      seedSession(null);
      let resolveEmbed: (v: Float32Array[]) => void = () => {};
      mockResolveEmbeddings.mockReturnValue({
        key: 'local:m1',
        embed: () => new Promise((r) => { resolveEmbed = r; }),
      });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });
      const handler = findHandler();

      const result = handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });

      expect(result).toEqual(expect.objectContaining({ id: 's1', categoryId: 'cat-1' }));
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled(); // still pending
      resolveEmbed([new Float32Array([1, 0])]); // avoid an unhandled-rejection dangling from the test
    });

    it('a failed embed never surfaces as a move failure', async () => {
      seedSession(null);
      mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockRejectedValue(new Error('boom')) });
      mockCentroid.getSessionFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });
      const handler = findHandler();

      expect(() => handler({}, 's1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' })).not.toThrow();
      await flush();
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });
  });

  it('searchSessionsByContent handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:search'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.searchSessionsByContent.mockReturnValue([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);

    const result = handler({}, 'matched phrase');

    expect(mockDb.searchSessionsByContent).toHaveBeenCalledWith('matched phrase');
    expect(result).toEqual([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);
  });

  it('searchSessionsByContent handler wraps db errors', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:search'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.searchSessionsByContent.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, 'boom query')).toThrow('Failed to search sessions:');
  });
});

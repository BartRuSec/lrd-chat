import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Category, Session } from '../types.js';

const mockCategories: Category[] = [];

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'cat-1',
  name: 'Work',
  description: '',
  collapsed: false,
  autoClassifyActive: false,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const mockDb = {
  getAllCategories: vi.fn(() => mockCategories),
  createCategory: vi.fn((name: string) =>
    makeCategory({ id: `cat-${mockCategories.length + 1}`, name, createdAt: Date.now(), updatedAt: Date.now() }),
  ),
  renameCategory: vi.fn(() => null as Category | null),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
  setCategoryCollapsed: vi.fn(),
  setCategoryContent: vi.fn(() => null as Category | null),
  getCategory: vi.fn(() => null as Category | null),
  getSession: vi.fn(() => null as Session | null),
};

const mockCentroid = {
  ensureCategoryEmbeddings: vi.fn(async () => {}),
  getActiveClassifiableCategories: vi.fn(() => [] as Array<{ id: string; embedding: Float32Array }>),
  commitAutoClassification: vi.fn(() => null as string | null),
  commitAutoClassifications: vi.fn(() => [] as string[]),
  foldSessionIntoCategoryCentroid: vi.fn(),
  foldSessionsIntoCategoryCentroid: vi.fn(),
  getUnassignedSessionsForClassification: vi.fn(() => [] as Array<{ id: string; userMsg: string; aiMsg: string }>),
};

const mockCentroidRebuildScheduler = { onStatusChange: vi.fn((_listener: (pendingCount: number) => void) => () => {}) };

const mockEmbedTextsApi = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockEmbedTextsLocal = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockIsModelDownloaded = vi.fn(() => true);
const mockPickBestCategory = vi.fn(() => null as { categoryId: string; score: number; runnerUp?: { categoryId: string; score: number } } | null);

const mockGetAllWindows = vi.fn(() => [] as Array<{ webContents: { send: ReturnType<typeof vi.fn> } }>);

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
  BrowserWindow: { getAllWindows: mockGetAllWindows },
}));

vi.mock('../db/db.js', () => ({
  getAllCategories: mockDb.getAllCategories,
  createCategory: mockDb.createCategory,
  renameCategory: mockDb.renameCategory,
  deleteCategory: mockDb.deleteCategory,
  reorderCategories: mockDb.reorderCategories,
  setCategoryCollapsed: mockDb.setCategoryCollapsed,
  setCategoryContent: mockDb.setCategoryContent,
  getCategory: mockDb.getCategory,
}));

vi.mock('../sessions/sessions.js', () => ({
  getSession: mockDb.getSession,
}));

vi.mock('../classification/categoryCentroid.js', () => ({
  ensureCategoryEmbeddings: mockCentroid.ensureCategoryEmbeddings,
  getActiveClassifiableCategories: mockCentroid.getActiveClassifiableCategories,
  commitAutoClassification: mockCentroid.commitAutoClassification,
  commitAutoClassifications: mockCentroid.commitAutoClassifications,
  foldSessionIntoCategoryCentroid: mockCentroid.foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid: mockCentroid.foldSessionsIntoCategoryCentroid,
  getUnassignedSessionsForClassification: mockCentroid.getUnassignedSessionsForClassification,
  centroidRebuildScheduler: mockCentroidRebuildScheduler,
}));

vi.mock('../classification/embeddingClassifier.js', () => ({
  sessionEmbeddingText: (userMsg: string, aiMsg: string) => `${userMsg}|${aiMsg}`,
  pickBestCategory: mockPickBestCategory,
  scoreCategories: () => [],
  withE5Prefix: (_key: string, _kind: 'query' | 'passage', texts: string[]) => texts,
}));

// `resolveEmbeddings` itself is NOT mocked — its real dispatch logic (now in
// `embeddings/embeddings.ts`) runs for real here, so these tests keep
// verifying the actual key format / local-vs-api routing categories.ts
// depends on. Only its two backend primitives (private to `embeddings/`)
// are stubbed, since there's no live embeddings endpoint in CI. See
// `embeddings/embeddings.test.ts` for `resolveEmbeddings`'s own direct,
// module-local unit coverage.
vi.mock('../embeddings/embeddings.api.js', () => ({
  embedTexts: mockEmbedTextsApi,
}));

vi.mock('../embeddings/embeddings.local.js', () => ({
  embedTextsLocal: mockEmbedTextsLocal,
  isModelDownloaded: mockIsModelDownloaded,
}));

const { registerCategoryHandlers } = await import('./categories.js');

const API_CONFIG = {
  embeddingsProvider: 'api' as const,
  apiEndpoint: 'http://localhost:8000/v1',
  apiKey: undefined,
  apiType: 'openai' as const,
  embeddingsModel: 'text-embedding-3-small',
};
const LOCAL_CONFIG = {
  embeddingsProvider: 'local' as const,
  localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
};

describe('Category IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCategories.length = 0;
    mockEmbedTextsApi.mockImplementation(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
    mockEmbedTextsLocal.mockImplementation(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
    mockIsModelDownloaded.mockReturnValue(true);
    mockPickBestCategory.mockReturnValue(null);
    mockCentroid.ensureCategoryEmbeddings.mockResolvedValue(undefined);
    const { ipcMain } = await import('electron');
    ipcHandleMock = ipcMain.handle;
    registerCategoryHandlers();
  });

  const findHandler = (channel: string) => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === channel
    )?.[1];
    expect(handler).toBeDefined();
    return handler;
  };

  it('broadcasts the centroid rebuild scheduler status to every open window', () => {
    expect(mockCentroidRebuildScheduler.onStatusChange).toHaveBeenCalledTimes(1);
    const statusListener = mockCentroidRebuildScheduler.onStatusChange.mock.calls[0][0] as (n: number) => void;

    const sendA = vi.fn();
    const sendB = vi.fn();
    mockGetAllWindows.mockReturnValue([{ webContents: { send: sendA } }, { webContents: { send: sendB } }]);

    statusListener(2);

    expect(sendA).toHaveBeenCalledWith('categor:centroid-rebuild-status', { pendingCount: 2 });
    expect(sendB).toHaveBeenCalledWith('categor:centroid-rebuild-status', { pendingCount: 2 });
  });

  it('categor:list returns db categories', () => {
    mockCategories.push(makeCategory());
    const handler = findHandler('categor:list');

    const result = handler({}) as Category[];

    expect(mockDb.getAllCategories).toHaveBeenCalledTimes(1);
    expect(result).toEqual(mockCategories);
  });

  it('categor:list wraps db errors', () => {
    mockDb.getAllCategories.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:list');

    expect(() => handler({})).toThrow('Failed to list categories:');
  });

  it('categor:create returns the created category', () => {
    const handler = findHandler('categor:create');

    const result = handler({}, 'Work') as Category;

    expect(mockDb.createCategory).toHaveBeenCalledWith('Work');
    expect(result).toEqual(expect.objectContaining({ id: 'cat-1', name: 'Work' }));
  });

  it('categor:create wraps db errors', () => {
    mockDb.createCategory.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:create');

    expect(() => handler({}, 'Work')).toThrow('Failed to create category:');
  });

  it('categor:rename delegates (id, name)', () => {
    mockDb.renameCategory.mockReturnValue(makeCategory({ name: 'Work 2', updatedAt: 2 }));
    const handler = findHandler('categor:rename');

    expect(() => handler({}, 'cat-1', 'Work 2')).not.toThrow();
    expect(mockDb.renameCategory).toHaveBeenCalledWith('cat-1', 'Work 2');
  });

  it('categor:rename throws Category not found when db returns null', () => {
    mockDb.renameCategory.mockReturnValue(null);
    const handler = findHandler('categor:rename');

    expect(() => handler({}, 'ghost', 'X')).toThrow('Category not found');
  });

  it('categor:rename wraps db errors', () => {
    mockDb.renameCategory.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:rename');

    expect(() => handler({}, 'cat-1', 'X')).toThrow('Failed to rename category:');
  });

  it('categor:delete delegates (id, mode)', () => {
    const handler = findHandler('categor:delete');

    handler({}, 'cat-1', 'with-sessions');
    expect(mockDb.deleteCategory).toHaveBeenCalledWith('cat-1', 'with-sessions');

    handler({}, 'cat-1', 'only');
    expect(mockDb.deleteCategory).toHaveBeenCalledWith('cat-1', 'only');
  });

  it('categor:delete wraps db errors', () => {
    mockDb.deleteCategory.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:delete');

    expect(() => handler({}, 'cat-1', 'only')).toThrow('Failed to delete category:');
  });

  it('categor:reorder delegates the id list', () => {
    const handler = findHandler('categor:reorder');

    handler({}, ['b', 'a', 'c']);

    expect(mockDb.reorderCategories).toHaveBeenCalledWith(['b', 'a', 'c']);
  });

  it('categor:reorder wraps db errors', () => {
    mockDb.reorderCategories.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:reorder');

    expect(() => handler({}, ['a'])).toThrow('Failed to reorder categories:');
  });

  it('categor:setCollapsed delegates (id, collapsed)', () => {
    const handler = findHandler('categor:setCollapsed');

    handler({}, 'cat-1', true);
    expect(mockDb.setCategoryCollapsed).toHaveBeenCalledWith('cat-1', true);

    handler({}, 'cat-1', false);
    expect(mockDb.setCategoryCollapsed).toHaveBeenCalledWith('cat-1', false);
  });

  it('categor:setCollapsed wraps db errors', () => {
    mockDb.setCategoryCollapsed.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:setCollapsed');

    expect(() => handler({}, 'cat-1', true)).toThrow('Failed to update category:');
  });

  it('categor:setContent delegates (id, content) and returns the updated category', () => {
    const updated = makeCategory({ description: 'client emails', autoClassifyActive: true, updatedAt: 2 });
    mockDb.setCategoryContent.mockReturnValue(updated);
    const handler = findHandler('categor:setContent');

    const result = handler({}, 'cat-1', { name: 'Work', description: 'client emails', active: true });

    expect(mockDb.setCategoryContent).toHaveBeenCalledWith('cat-1', { name: 'Work', description: 'client emails', active: true });
    expect(result).toEqual(updated);
  });

  it('categor:setContent throws Category not found when db returns null', () => {
    mockDb.setCategoryContent.mockReturnValue(null);
    const handler = findHandler('categor:setContent');

    expect(() => handler({}, 'ghost', { name: 'X', description: '', active: false })).toThrow('Category not found');
  });

  it('categor:setContent wraps db errors (e.g. the active-classify cap)', () => {
    mockDb.setCategoryContent.mockImplementation(() => {
      throw new Error('setCategoryContent: maximum of 100 auto-classify categories already reached');
    });
    const handler = findHandler('categor:setContent');

    expect(() => handler({}, 'cat-1', { name: 'X', description: '', active: true })).toThrow(
      'Failed to update category:',
    );
  });

  describe('categor:classifySession', () => {
    const baseParams = { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello', ...API_CONFIG };

    it('skips without any db/network work when apiType is anthropic (API mode)', async () => {
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { ...baseParams, apiType: 'anthropic' as const });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips without any db/network work when autoClassifyEnabled is false — the master switch is off', async () => {
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { ...baseParams, autoClassifyEnabled: false });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips when no embeddings model is configured (API mode)', async () => {
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { ...baseParams, embeddingsModel: undefined });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
    });

    it('skips when the local model is not downloaded (Local mode)', async () => {
      mockIsModelDownloaded.mockReturnValue(false);
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello', ...LOCAL_CONFIG });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
    });

    it('skips when the session is already categorized', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: 'already', name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      const handler = findHandler('categor:classifySession');

      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips when the session is not found', async () => {
      mockDb.getSession.mockReturnValue(null);
      const handler = findHandler('categor:classifySession');

      expect(await handler({}, baseParams)).toEqual({ outcome: 'skipped', categoryId: null });
    });

    it('ensures category embeddings are fresh, embeds the session, and commits the best match', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.8 });
      mockCentroid.commitAutoClassification.mockReturnValue('cat-1');

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      expect(mockCentroid.ensureCategoryEmbeddings).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'api:text-embedding-3-small' }),
      );
      expect(mockCentroid.getActiveClassifiableCategories).toHaveBeenCalledWith('api:text-embedding-3-small');
      expect(mockEmbedTextsApi).toHaveBeenCalledWith(['hi|hello'], expect.anything());
      expect(mockCentroid.commitAutoClassification).toHaveBeenCalledWith('s1', 'cat-1');
      expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', expect.any(Float32Array));
      expect(result).toEqual({ outcome: 'classified', categoryId: 'cat-1', score: 0.8, runnerUp: undefined });
    });

    it('Local mode resolves to embedTextsLocal and the "local:<id>:<dtype>" key', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.8 });
      mockCentroid.commitAutoClassification.mockReturnValue('cat-1');

      const handler = findHandler('categor:classifySession');
      await handler({}, { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello', ...LOCAL_CONFIG });

      expect(mockEmbedTextsLocal).toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
      expect(mockCentroid.getActiveClassifiableCategories).toHaveBeenCalledWith('local:Xenova/multilingual-e5-small:q8');
    });

    it('forwards matchThreshold to pickBestCategory', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue(null);

      const handler = findHandler('categor:classifySession');
      await handler({}, { ...baseParams, matchThreshold: 0.7 });

      expect(mockPickBestCategory).toHaveBeenCalledWith(expect.any(Float32Array), expect.anything(), 0.7, undefined);
    });

    it('no category clears the floor+margin bar → outcome "no-match"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue(null);

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'no-match', categoryId: null });
      expect(mockCentroid.commitAutoClassification).not.toHaveBeenCalled();
    });

    it('a match that loses the race (commit returns null) reports "skipped", not "classified"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.9 });
      mockCentroid.commitAutoClassification.mockReturnValue(null);

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null, score: 0.9, runnerUp: undefined });
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('never throws — a bad/unreachable embeddings backend is caught and reported as skipped', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockEmbedTextsApi.mockRejectedValueOnce(new Error('network down'));

      const handler = findHandler('categor:classifySession');
      await expect(handler({}, baseParams)).resolves.toEqual({ outcome: 'skipped', categoryId: null });
    });
  });

  describe('categor:classifyAll', () => {
    it('returns a zero summary with no db/network work when embeddings are not configured', async () => {
      const handler = findHandler('categor:classifyAll');

      const result = await handler({}, undefined, undefined);

      expect(result).toEqual({ checked: 0, assigned: 0 });
      expect(mockCentroid.getUnassignedSessionsForClassification).not.toHaveBeenCalled();
    });

    it('returns a zero summary with no db/network work when autoClassifyEnabled is false — the master switch is off', async () => {
      const handler = findHandler('categor:classifyAll');

      const result = await handler({}, undefined, { ...API_CONFIG, autoClassifyEnabled: false });

      expect(result).toEqual({ checked: 0, assigned: 0 });
      expect(mockCentroid.getUnassignedSessionsForClassification).not.toHaveBeenCalled();
    });

    it('assigns every unassigned session to its own best-matching category, across ALL active categories at once', async () => {
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([
        { id: 'cat-1', embedding: new Float32Array([1, 0, 0]) },
        { id: 'cat-2', embedding: new Float32Array([0, 1, 0]) },
      ]);
      mockCentroid.getUnassignedSessionsForClassification.mockReturnValue([
        { id: 's1', userMsg: 'a', aiMsg: 'b' },
        { id: 's2', userMsg: 'c', aiMsg: 'd' },
      ]);
      mockPickBestCategory
        .mockReturnValueOnce({ categoryId: 'cat-1', score: 0.9 }) // s1 → cat-1
        .mockReturnValueOnce({ categoryId: 'cat-2', score: 0.9 }); // s2 → cat-2
      mockCentroid.commitAutoClassifications.mockReturnValue(['s1', 's2']);

      const handler = findHandler('categor:classifyAll');
      const result = await handler({}, 25, API_CONFIG);

      expect(mockCentroid.commitAutoClassifications).toHaveBeenCalledWith([
        { sessionId: 's1', categoryId: 'cat-1' },
        { sessionId: 's2', categoryId: 'cat-2' },
      ]);
      // One batched fold call per category, not one per session.
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledTimes(2);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', [expect.any(Float32Array)]);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledWith('cat-2', [expect.any(Float32Array)]);
      expect(result).toEqual({ checked: 2, assigned: 2 });
    });

    it('a session with no match among any active category is neither committed nor folded', async () => {
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockCentroid.getUnassignedSessionsForClassification.mockReturnValue([{ id: 's1', userMsg: 'a', aiMsg: 'b' }]);
      mockPickBestCategory.mockReturnValue(null);
      mockCentroid.commitAutoClassifications.mockReturnValue([]);

      const handler = findHandler('categor:classifyAll');
      const result = await handler({}, undefined, API_CONFIG);

      expect(mockCentroid.commitAutoClassifications).toHaveBeenCalledWith([]);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).not.toHaveBeenCalled();
      expect(result).toEqual({ checked: 1, assigned: 0 });
    });

    it('wraps unexpected errors', async () => {
      mockCentroid.getActiveClassifiableCategories.mockImplementation(() => {
        throw new Error('boom');
      });
      const handler = findHandler('categor:classifyAll');

      await expect(handler({}, undefined, API_CONFIG)).rejects.toThrow('Failed to classify sessions:');
    });
  });

  describe('categor:refreshCentroids', () => {
    it('resolves the embeddings backend and ensures every stale category is refreshed', async () => {
      const handler = findHandler('categor:refreshCentroids');

      await handler({}, LOCAL_CONFIG);

      expect(mockCentroid.ensureCategoryEmbeddings).toHaveBeenCalledWith(expect.objectContaining({ key: 'local:Xenova/multilingual-e5-small:q8' }));
    });

    it('no-ops when the embeddings backend cannot be resolved (e.g. the model is not downloaded)', async () => {
      mockIsModelDownloaded.mockReturnValue(false);
      const handler = findHandler('categor:refreshCentroids');

      await handler({}, LOCAL_CONFIG);

      expect(mockCentroid.ensureCategoryEmbeddings).not.toHaveBeenCalled();
    });

    it('swallows an unexpected error instead of rejecting — this is a fire-and-forget call from the renderer', async () => {
      mockCentroid.ensureCategoryEmbeddings.mockRejectedValue(new Error('boom'));
      const handler = findHandler('categor:refreshCentroids');

      await expect(handler({}, LOCAL_CONFIG)).resolves.toBeUndefined();
    });
  });
});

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
  getCategoriesNeedingEmbedding: vi.fn(() => [] as Category[]),
  saveCategoryEmbeddings: vi.fn(),
  getActiveClassifiableCategories: vi.fn(() => [] as Array<{ id: string; embedding: Float32Array }>),
  commitAutoClassification: vi.fn(() => null as string | null),
  commitAutoClassifications: vi.fn(() => 0),
  getUnassignedSessionsForClassification: vi.fn(() => [] as Array<{ id: string; userMsg: string; aiMsg: string }>),
};

const mockEmbedTexts = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockPickBestCategory = vi.fn(() => null as { categoryId: string; score: number; runnerUp?: { categoryId: string; score: number } } | null);

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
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
  getSession: mockDb.getSession,
  getCategoriesNeedingEmbedding: mockDb.getCategoriesNeedingEmbedding,
  saveCategoryEmbeddings: mockDb.saveCategoryEmbeddings,
  getActiveClassifiableCategories: mockDb.getActiveClassifiableCategories,
  commitAutoClassification: mockDb.commitAutoClassification,
  commitAutoClassifications: mockDb.commitAutoClassifications,
  getUnassignedSessionsForClassification: mockDb.getUnassignedSessionsForClassification,
}));

vi.mock('../db/embeddingClassifier.js', () => ({
  categoryEmbeddingText: (name: string, description: string) => `${name}|${description}`,
  sessionEmbeddingText: (userMsg: string, aiMsg: string) => `${userMsg}|${aiMsg}`,
  pickBestCategory: mockPickBestCategory,
  scoreCategories: () => [],
}));

vi.mock('./embeddings.js', () => ({
  embedTexts: mockEmbedTexts,
}));

const { registerCategoryHandlers } = await import('./categories.js');

const OPENAI_CONFIG = { apiEndpoint: 'http://localhost:8000/v1', apiKey: undefined, apiType: 'openai' as const, embeddingsModel: 'text-embedding-3-small' };

describe('Category IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCategories.length = 0;
    mockEmbedTexts.mockImplementation(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
    mockPickBestCategory.mockReturnValue(null);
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
    const baseParams = { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello', ...OPENAI_CONFIG };

    it('skips without any db/network work when apiType is anthropic', async () => {
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { ...baseParams, apiType: 'anthropic' as const });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
      expect(mockEmbedTexts).not.toHaveBeenCalled();
    });

    it('skips when no embeddings model is configured', async () => {
      const handler = findHandler('categor:classifySession');
      const result = await handler({}, { ...baseParams, embeddingsModel: undefined });

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
    });

    it('skips when the session is already categorized', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: 'already', name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      const handler = findHandler('categor:classifySession');

      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockEmbedTexts).not.toHaveBeenCalled();
    });

    it('skips when the session is not found', async () => {
      mockDb.getSession.mockReturnValue(null);
      const handler = findHandler('categor:classifySession');

      expect(await handler({}, baseParams)).toEqual({ outcome: 'skipped', categoryId: null });
    });

    it('embeds stale category embeddings first, then the session, and commits the best match', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockDb.getCategoriesNeedingEmbedding.mockReturnValue([makeCategory({ id: 'cat-stale' })]);
      mockDb.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-stale', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-stale', score: 0.8 });
      mockDb.commitAutoClassification.mockReturnValue('cat-stale');

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      // Category embeddings computed (1 batch call) before the session's own embed call.
      expect(mockEmbedTexts).toHaveBeenCalledTimes(2);
      expect(mockDb.saveCategoryEmbeddings).toHaveBeenCalledWith([
        { id: 'cat-stale', embedding: expect.any(Float32Array), model: 'text-embedding-3-small' },
      ]);
      expect(mockDb.commitAutoClassification).toHaveBeenCalledWith('s1', 'cat-stale');
      expect(result).toEqual({ outcome: 'classified', categoryId: 'cat-stale', score: 0.8, runnerUp: undefined });
    });

    it('no category clears the floor+margin bar → outcome "no-match"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockDb.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue(null);

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'no-match', categoryId: null });
      expect(mockDb.commitAutoClassification).not.toHaveBeenCalled();
    });

    it('a match that loses the race (commit returns null) reports "skipped", not "classified"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockDb.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.9 });
      mockDb.commitAutoClassification.mockReturnValue(null);

      const handler = findHandler('categor:classifySession');
      const result = await handler({}, baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null, score: 0.9, runnerUp: undefined });
    });

    it('never throws — a bad/unreachable embeddings endpoint is caught and reported as skipped', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 });
      mockDb.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockEmbedTexts.mockRejectedValueOnce(new Error('network down'));

      const handler = findHandler('categor:classifySession');
      await expect(handler({}, baseParams)).resolves.toEqual({ outcome: 'skipped', categoryId: null });
    });
  });

  describe('categor:classifyUnassigned', () => {
    it('unknown category id throws', async () => {
      mockDb.getCategory.mockReturnValue(null);
      const handler = findHandler('categor:classifyUnassigned');

      await expect(handler({}, 'ghost', undefined, OPENAI_CONFIG)).rejects.toThrow(
        "Failed to classify unassigned sessions: Error: unknown category id 'ghost'",
      );
    });

    it('returns a zero summary with no db/network work when embeddings are not configured', async () => {
      mockDb.getCategory.mockReturnValue(makeCategory());
      const handler = findHandler('categor:classifyUnassigned');

      const result = await handler({}, 'cat-1', undefined, undefined);

      expect(result).toEqual({ checked: 0, assigned: 0 });
      expect(mockDb.getUnassignedSessionsForClassification).not.toHaveBeenCalled();
    });

    it('only assigns a session to categoryId when it is that session\'s best match among ALL active categories', async () => {
      mockDb.getCategory.mockReturnValue(makeCategory({ id: 'cat-1' }));
      mockDb.getActiveClassifiableCategories.mockReturnValue([
        { id: 'cat-1', embedding: new Float32Array([1, 0, 0]) },
        { id: 'cat-2', embedding: new Float32Array([0, 1, 0]) },
      ]);
      mockDb.getUnassignedSessionsForClassification.mockReturnValue([
        { id: 's1', userMsg: 'a', aiMsg: 'b' },
        { id: 's2', userMsg: 'c', aiMsg: 'd' },
      ]);
      mockPickBestCategory
        .mockReturnValueOnce({ categoryId: 'cat-1', score: 0.9 }) // s1 → cat-1 (matches)
        .mockReturnValueOnce({ categoryId: 'cat-2', score: 0.9 }); // s2 → cat-2 (a different category wins)
      mockDb.commitAutoClassifications.mockReturnValue(1);

      const handler = findHandler('categor:classifyUnassigned');
      const result = await handler({}, 'cat-1', 25, OPENAI_CONFIG);

      expect(mockDb.commitAutoClassifications).toHaveBeenCalledWith([{ sessionId: 's1', categoryId: 'cat-1' }]);
      expect(result).toEqual({ checked: 2, assigned: 1 });
    });

    it('wraps unexpected errors', async () => {
      mockDb.getCategory.mockReturnValue(makeCategory());
      mockDb.getActiveClassifiableCategories.mockImplementation(() => {
        throw new Error('boom');
      });
      const handler = findHandler('categor:classifyUnassigned');

      await expect(handler({}, 'cat-1', undefined, OPENAI_CONFIG)).rejects.toThrow(
        'Failed to classify unassigned sessions:',
      );
    });
  });
});

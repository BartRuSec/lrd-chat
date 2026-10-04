import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Category } from '../types.js';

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
};

const mockClassification = {
  classifySession: vi.fn(),
  classifyAllSessions: vi.fn(),
  refreshCentroids: vi.fn(),
  checkCalibrationEligibility: vi.fn(),
  runCalibration: vi.fn(),
  centroidRebuildScheduler: { onStatusChange: vi.fn((_listener: (pendingCount: number) => void) => () => {}) },
};

const mockResolveEmbeddings = vi.fn(() => null as { key: string; embed: (texts: string[]) => Promise<Float32Array[]> } | null);

const mockGetAllWindows = vi.fn(() => [] as Array<{ webContents: { send: ReturnType<typeof vi.fn> } }>);

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
  BrowserWindow: { getAllWindows: mockGetAllWindows },
}));

vi.mock('../categories/categories.js', () => ({
  getAllCategories: mockDb.getAllCategories,
  createCategory: mockDb.createCategory,
  renameCategory: mockDb.renameCategory,
  deleteCategory: mockDb.deleteCategory,
  reorderCategories: mockDb.reorderCategories,
  setCategoryCollapsed: mockDb.setCategoryCollapsed,
  setCategoryContent: mockDb.setCategoryContent,
}));

// The actual classify/calibrate/refresh BEHAVIOR is unit-tested directly
// against `classification/classification.ts` in `classification.test.ts` —
// this file only verifies the IPC layer delegates to it and wires the
// centroid-rebuild broadcast, so `classification/classification.js` is
// mocked as a black box here.
vi.mock('../classification/classification.js', () => ({
  classifySession: mockClassification.classifySession,
  classifyAllSessions: mockClassification.classifyAllSessions,
  refreshCentroids: mockClassification.refreshCentroids,
  checkCalibrationEligibility: mockClassification.checkCalibrationEligibility,
  runCalibration: mockClassification.runCalibration,
  centroidRebuildScheduler: mockClassification.centroidRebuildScheduler,
}));

vi.mock('../embeddings/embeddings.js', () => ({
  resolveEmbeddings: mockResolveEmbeddings,
}));

const { registerCategoryHandlers } = await import('./categories.js');

describe('Category IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCategories.length = 0;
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
    expect(mockClassification.centroidRebuildScheduler.onStatusChange).toHaveBeenCalledTimes(1);
    const statusListener = mockClassification.centroidRebuildScheduler.onStatusChange.mock.calls[0][0] as (n: number) => void;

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

  it('categor:classifySession delegates to classification.classifySession', async () => {
    mockClassification.classifySession.mockResolvedValue({ outcome: 'classified', categoryId: 'cat-1' });
    const handler = findHandler('categor:classifySession');
    const params = { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello', embeddingsProvider: 'api' as const };

    const result = await handler({}, params);

    expect(mockClassification.classifySession).toHaveBeenCalledWith(params);
    expect(result).toEqual({ outcome: 'classified', categoryId: 'cat-1' });
  });

  it('categor:classifyAll delegates to classification.classifyAllSessions', async () => {
    mockClassification.classifyAllSessions.mockResolvedValue({ checked: 2, assigned: 1 });
    const handler = findHandler('categor:classifyAll');

    const result = await handler({}, 25, { embeddingsProvider: 'api' as const });

    expect(mockClassification.classifyAllSessions).toHaveBeenCalledWith(25, { embeddingsProvider: 'api' });
    expect(result).toEqual({ checked: 2, assigned: 1 });
  });

  it('categor:checkCalibrationEligibility delegates to classification.checkCalibrationEligibility', () => {
    mockClassification.checkCalibrationEligibility.mockReturnValue({ eligible: true, qualifyingCategoryCount: 2, totalLabeledSessions: 20, perCategory: [] });
    const handler = findHandler('categor:checkCalibrationEligibility');

    const result = handler({});

    expect(result).toEqual({ eligible: true, qualifyingCategoryCount: 2, totalLabeledSessions: 20, perCategory: [] });
  });

  it('categor:calibrateMatching resolves the embeddings backend and delegates to classification.runCalibration', async () => {
    const resolved = { key: 'api:text-embedding-3-small', embed: vi.fn() };
    mockResolveEmbeddings.mockReturnValue(resolved);
    mockClassification.runCalibration.mockResolvedValue({ eligible: false });
    const handler = findHandler('categor:calibrateMatching');
    const config = { embeddingsProvider: 'api' as const, apiType: 'openai' as const, embeddingsModel: 'text-embedding-3-small' };

    const result = await handler({}, config);

    expect(mockClassification.runCalibration).toHaveBeenCalledWith(resolved, expect.any(Number), expect.any(Number));
    expect(result).toEqual({ eligible: false });
  });

  it('categor:calibrateMatching returns { eligible: false } without calling runCalibration when no embeddings backend resolves', async () => {
    mockResolveEmbeddings.mockReturnValue(null);
    const handler = findHandler('categor:calibrateMatching');

    const result = await handler({}, { embeddingsProvider: 'local' as const });

    expect(mockClassification.runCalibration).not.toHaveBeenCalled();
    expect(result).toEqual({ eligible: false });
  });

  it('categor:refreshCentroids delegates to classification.refreshCentroids', async () => {
    mockClassification.refreshCentroids.mockResolvedValue(undefined);
    const handler = findHandler('categor:refreshCentroids');
    const config = { embeddingsProvider: 'local' as const };

    await handler({}, config);

    expect(mockClassification.refreshCentroids).toHaveBeenCalledWith(config);
  });
});

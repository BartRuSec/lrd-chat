import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Category } from '../types.js';

const mockCategories: Category[] = [];
const defaultFilter = { phrases: [], matchMode: 'any' as const, active: false };

const mockDb = {
  getAllCategories: vi.fn(() => mockCategories),
  createCategory: vi.fn((name: string) => ({
    id: `cat-${mockCategories.length + 1}`,
    name,
    collapsed: false,
    filter: defaultFilter,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  renameCategory: vi.fn(() => null as Category | null),
  deleteCategory: vi.fn(),
  reorderCategories: vi.fn(),
  setCategoryCollapsed: vi.fn(),
  setCategoryFilter: vi.fn(() => null as Category | null),
  applyCategoryFilterToExisting: vi.fn(() => ({ checked: 0, assigned: 0 })),
};

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock('../db/db', () => ({
  getAllCategories: mockDb.getAllCategories,
  createCategory: mockDb.createCategory,
  renameCategory: mockDb.renameCategory,
  deleteCategory: mockDb.deleteCategory,
  reorderCategories: mockDb.reorderCategories,
  setCategoryCollapsed: mockDb.setCategoryCollapsed,
  setCategoryFilter: mockDb.setCategoryFilter,
  applyCategoryFilterToExisting: mockDb.applyCategoryFilterToExisting,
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

  it('categor:list returns db categories', () => {
    mockCategories.push({ id: 'cat-1', name: 'Work', collapsed: false, filter: defaultFilter, createdAt: 1, updatedAt: 1 });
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
    mockDb.renameCategory.mockReturnValue({ id: 'cat-1', name: 'Work 2', collapsed: false, filter: defaultFilter, createdAt: 1, updatedAt: 2 });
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

  it('categor:setFilter delegates (id, filter) and returns the updated category', () => {
    const updated = { id: 'cat-1', name: 'Work', collapsed: false, filter: { phrases: ['react'], matchMode: 'any' as const, active: true }, createdAt: 1, updatedAt: 2 };
    mockDb.setCategoryFilter.mockReturnValue(updated);
    const handler = findHandler('categor:setFilter');

    const result = handler({}, 'cat-1', { phrases: ['react'], matchMode: 'any', active: true });

    expect(mockDb.setCategoryFilter).toHaveBeenCalledWith('cat-1', { phrases: ['react'], matchMode: 'any', active: true });
    expect(result).toEqual(updated);
  });

  it('categor:setFilter throws Category not found when db returns null', () => {
    mockDb.setCategoryFilter.mockReturnValue(null);
    const handler = findHandler('categor:setFilter');

    expect(() => handler({}, 'ghost', { phrases: [], matchMode: 'any', active: false })).toThrow('Category not found');
  });

  it('categor:setFilter wraps db errors (e.g. the active-filter cap)', () => {
    mockDb.setCategoryFilter.mockImplementation(() => {
      throw new Error('setCategoryFilter: maximum of 100 active filters already reached');
    });
    const handler = findHandler('categor:setFilter');

    expect(() => handler({}, 'cat-1', { phrases: [], matchMode: 'any', active: true })).toThrow(
      'Failed to update category filter:',
    );
  });

  it('categor:applyFilterToExisting delegates (categoryId, limit) and returns the summary', () => {
    mockDb.applyCategoryFilterToExisting.mockReturnValue({ checked: 10, assigned: 3 });
    const handler = findHandler('categor:applyFilterToExisting');

    const result = handler({}, 'cat-1', 10);

    expect(mockDb.applyCategoryFilterToExisting).toHaveBeenCalledWith('cat-1', 10);
    expect(result).toEqual({ checked: 10, assigned: 3 });
  });

  it('categor:applyFilterToExisting wraps db errors', () => {
    mockDb.applyCategoryFilterToExisting.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('categor:applyFilterToExisting');

    expect(() => handler({}, 'cat-1', undefined)).toThrow('Failed to apply category filter:');
  });
});

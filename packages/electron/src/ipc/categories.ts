import { ipcMain } from 'electron';
import * as db from '../db/db.js';
import type { Category, CategoryFilterInput, ApplyCategoryFilterResult } from '../types.js';

export function registerCategoryHandlers(): void {
  ipcMain.handle('categor:list', (): Category[] => {
    try {
      return db.getAllCategories();
    } catch (error) {
      throw new Error(`Failed to list categories: ${error}`);
    }
  });

  ipcMain.handle('categor:create', (_event, name: string): Category => {
    try {
      return db.createCategory(name);
    } catch (error) {
      throw new Error(`Failed to create category: ${error}`);
    }
  });

  ipcMain.handle('categor:rename', (_event, id: string, name: string): void => {
    try {
      const renamed = db.renameCategory(id, name);
      if (!renamed) throw new Error(`Category not found: ${id}`);
    } catch (error) {
      throw new Error(`Failed to rename category: ${error}`);
    }
  });

  ipcMain.handle('categor:delete', (_event, id: string, mode: 'with-sessions' | 'only'): void => {
    try {
      db.deleteCategory(id, mode);
    } catch (error) {
      throw new Error(`Failed to delete category: ${error}`);
    }
  });

  ipcMain.handle('categor:reorder', (_event, orderedIds: string[]): void => {
    try {
      db.reorderCategories(orderedIds);
    } catch (error) {
      throw new Error(`Failed to reorder categories: ${error}`);
    }
  });

  ipcMain.handle('categor:setCollapsed', (_event, id: string, collapsed: boolean): void => {
    try {
      db.setCategoryCollapsed(id, collapsed);
    } catch (error) {
      throw new Error(`Failed to update category: ${error}`);
    }
  });

  ipcMain.handle('categor:setFilter', (_event, id: string, filter: CategoryFilterInput): Category => {
    try {
      const updated = db.setCategoryFilter(id, filter);
      if (!updated) throw new Error(`Category not found: ${id}`);
      return updated;
    } catch (error) {
      throw new Error(`Failed to update category filter: ${error}`);
    }
  });

  ipcMain.handle(
    'categor:applyFilterToExisting',
    (_event, categoryId: string, limit?: number): ApplyCategoryFilterResult => {
      try {
        return db.applyCategoryFilterToExisting(categoryId, limit);
      } catch (error) {
        throw new Error(`Failed to apply category filter: ${error}`);
      }
    },
  );
}

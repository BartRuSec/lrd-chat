import { useCategoryStore } from '../stores/categoryStore';

/**
 * Selector hook for the category store — same shape as `useSessions`
 * (state + actions, one store). The Sidebar pairs it with a local
 * `useMemo` over `buildSessionGroups`; there is deliberately no
 * `useSessionGroups` hook because search filtering is Sidebar-local.
 */
export const useCategories = () => {
  const categories = useCategoryStore((s) => s.categories);
  const isLoading = useCategoryStore((s) => s.isLoading);
  const loadCategories = useCategoryStore((s) => s.loadCategories);
  const createCategory = useCategoryStore((s) => s.createCategory);
  const renameCategory = useCategoryStore((s) => s.renameCategory);
  const deleteCategory = useCategoryStore((s) => s.deleteCategory);
  const reorderCategories = useCategoryStore((s) => s.reorderCategories);
  const setCategoryCollapsed = useCategoryStore((s) => s.setCategoryCollapsed);
  const setCategoryFilter = useCategoryStore((s) => s.setCategoryFilter);
  const applyCategoryFilterToExisting = useCategoryStore((s) => s.applyCategoryFilterToExisting);

  return {
    categories,
    isLoading,
    loadCategories,
    createCategory,
    renameCategory,
    deleteCategory,
    reorderCategories,
    setCategoryCollapsed,
    setCategoryFilter,
    applyCategoryFilterToExisting,
  };
};

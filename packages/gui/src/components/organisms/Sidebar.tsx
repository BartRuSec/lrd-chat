import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Checkbox,
  List,
  ListItem,
  ListItemText,
  Typography,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Divider,
  InputAdornment,
  IconButton,
  Tooltip,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import DeleteIcon from '@mui/icons-material/Delete';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ChecklistIcon from '@mui/icons-material/Checklist';
import CreateNewFolderOutlinedIcon from '@mui/icons-material/CreateNewFolderOutlined';
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore';
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import { useSessions } from '../../hooks/useSessions';
import { useCategories } from '../../hooks/useCategories';
import { useSettings } from '../../hooks/useSettings';
import { eventsChannel } from '../../utils/eventsChannel';
import { useUiStore } from '../../stores/uiStore';
import { nextNewChatNumber } from '../../utils/naming';
import { reorderList } from '../../utils/reorderList';
import { CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD, CATEGORY_CLASSIFY_APPLY_BATCH_SIZE } from '@lrd-chat/shared/constants';
import { buildSessionGroups } from '../../utils/sessionGroups';
import type { Session, SessionSearchHit, Category, CategoryContentInput } from '../../types';
import SessionRow from '../molecules/SessionRow';
import CollapsedSessionList from '../molecules/CollapsedSessionList';
import CategoryHeader from '../molecules/CategoryHeader';
import CategoryDialog from './CategoryDialog';
import DeleteCategoryDialog from './DeleteCategoryDialog';
import ApplyCategoryFilterDialog from './ApplyCategoryFilterDialog';

/** Debounce for the (async) content search — the synchronous name filter never waits. */
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Sentinel `drag.overId` for the top-level drop zone (below) — distinguishes
 * "hovering the empty-top-level fallback target" from `overId: null` ("no
 * row hovered").
 */
const TOP_LEVEL_DROP_ID = '__top-level__';

/**
 * Session-list column. Expanded: New-chat button, search field, a "Chats"
 * list — a top-level (no-category) block followed by one block per category
 * (bold `CategoryHeader` with Edit/Delete menu, drag-reorderable, an
 * "Add category" button) — and the batch-delete confirmation
 * dialog (single delete is direct, no confirm).
 * Collapsed (`uiStore.sidebarOpen === false`, desktop): a 48 px icon strip —
 * expand, new-chat and `CollapsedSessionList` (one icon per session).
 *
 * Multi-select mode + selection, the category dialogs and the drag state are
 * transient view state (local `useState`, deliberately NOT a store — no new
 * store; a selector-level store would only add a subscription surface the
 * view doesn't need).
 *
 * Search: the name filter is synchronous; the message-CONTENT search is a
 * debounced (300 ms) main-process FTS call, unioned with the name filter,
 * with errors raised through the shared toast queue (`uiStore.showToast`).
 * Search filters WITHIN the grouped view — every category header stays
 * visible while searching, and a category holding at least one matching
 * session auto-expands for the duration of the search (its PERSISTED
 * collapse state is untouched — clearing the query reverts to it; toggling
 * a header while auto-expanded writes back the same persisted value rather
 * than inverting it, so a click can't silently un-collapse it for later —
 * see `handleToggleCollapse`). A select-mode "select all" checkbox in the
 * header selects every currently RENDERED session — search-matching only
 * while a query is active, AND excluding anything hidden inside a still-
 * collapsed category — see `groupsWithVisibility` / `filteredIds` /
 * `handleSelectAllFiltered`.
 *
 * Drag & drop (native HTML5, no library): the local `drag` state carries a
 * `kind: 'session' | 'category'` discriminator. Sessions drag over rows
 * (edge insertion, within or across lists) and over category HEADERS (drop
 * = move to the end of that category — the only drag-to-assign path; the
 * menu "Move to category" still works too). In-category order is the
 * user-defined `sort_order` sequence (input order — no recency). In select
 * mode, dragging a selected row moves the WHOLE selection (display order);
 * an unselected row moves alone. Category headers drag over each other
 * (`categor:reorder`); session→header and category→row drops are handled,
 * not no-ops. All the move math (target index, in-category tail) reads the
 * FULL unfiltered `sessions`/`categories` arrays, so dragging works
 * identically whether or not a search is active — including moving a
 * search-and/or-checkbox-selected multi-selection onto another category via
 * drag. Collapse state is persisted per category (schema v12
 * `categories.collapsed`) and a collapsed category renders its header only
 * (unless auto-expanded by a live search match, above).
 *
 * Per-row hover, marquee title, badges and select-mode checkboxes live in
 * `molecules/SessionRow` (+ atoms); the collapsed strip in
 * `molecules/CollapsedSessionList`.
 */
const Sidebar: React.FC = () => {
  const {
    sessions,
    activeSessionId,
    createSession,
    deleteSession,
    deleteSessions,
    renameSession,
    regenerateTitle,
    reorderSessions,
    setSessionCategory,
    setSessionPinned,
    switchSession,
    isSessionGenerating,
    isBackgroundGenerating,
    hasPendingResponse,
  } = useSessions();
  const {
    categories,
    createCategory,
    renameCategory,
    deleteCategory,
    reorderCategories,
    setCategoryCollapsed,
    setAllCategoriesCollapsed,
    setCategoryContent,
    classifyAll,
  } = useCategories();
  const { settings } = useSettings();
  // Derived in the main process (`SettingsSnapshot`) — unloaded reads as off.
  const autoClassifyReady = settings?.autoClassifyActive ?? false;
  const showToast = useUiStore((s) => s.showToast);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);

  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Category create/edit — one shared dialog, `category === null` = create.
  const [categoryDialog, setCategoryDialog] = useState<{ open: boolean; category: Category | null }>({
    open: false,
    category: null,
  });
  // Category delete target + its (unfiltered) session count for the dialog text.
  const [deleteTarget, setDeleteTarget] = useState<{ category: Category; sessionCount: number } | null>(null);
  // "Autoclassify" confirmation dialog — open above CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD.
  const [autoclassifyDialogOpen, setAutoclassifyDialogOpen] = useState(false);
  // Non-null while a confirmed bulk-apply is running its batches — drives the dialog's progress bar.
  const [applyFilterProgress, setApplyFilterProgress] = useState<{ processed: number; total: number } | null>(null);
  // Transient drag view state (same rule as selectMode — NOT a store). The
  // `kind` discriminator keeps session and category drags independent.
  const [drag, setDrag] = useState<{
    kind: 'session' | 'category';
    /** The dragged session, or ALL selected ids in display order (multi-select DnD, Q4). */
    sourceIds: string[];
    overId: string | null;
    edge: 'top' | 'bottom';
  } | null>(null);

  // Content search (async, debounced): hits from the main-process FTS search,
  // unioned with the synchronous name filter below. `latestContentQuery` is
  // the stale-response guard — a slow older response can never clobber the
  // hits of a newer query.
  const [contentHits, setContentHits] = useState<SessionSearchHit[]>([]);
  const latestContentQuery = useRef<string | null>(null);
  // The toast callback rides a ref (not an effect dep) so the debounce effect
  // below only re-runs on query changes — `showToast` reference churn would
  // otherwise re-arm the effect on every render.
  const showToastRef = useRef(showToast);
  useEffect(() => {
    showToastRef.current = showToast;
  });

  /** Query goes blank → drop the stale hits right here (event handler), so
   *  the effect below never sets state synchronously. */
  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setSearchQuery(value);
    if (!value.trim()) {
      latestContentQuery.current = null;
      setContentHits([]);
    }
  };

  const trimmedQuery = searchQuery.trim();
  useEffect(() => {
    if (!trimmedQuery) return;
    latestContentQuery.current = trimmedQuery;
    const timer = setTimeout(() => {
      eventsChannel().searchSessions(trimmedQuery)
        .then((hits) => {
          if (latestContentQuery.current === trimmedQuery) setContentHits(hits);
        })
        .catch(() => {
          if (latestContentQuery.current === trimmedQuery) {
            setContentHits([]);
            showToastRef.current({ severity: 'error', message: 'Failed to search chats' });
          }
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [trimmedQuery]);

  const handleNewChat = async () => {
    try {
      const nextNumber = nextNewChatNumber(sessions);
      const session = await createSession('New Chat', '', '', nextNumber); // persisted as `New Chat #${nextNumber}`
      switchSession(session.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to create chat';
      showToast({ severity: 'error', message });
    }
  };

  const handleRename = (id: string, currentName: string) => {
    setEditingSession(id);
    setNewName(currentName);
    setRenameDialogOpen(true);
  };

  const handleRenameSubmit = () => {
    if (editingSession && newName.trim()) {
      renameSession(editingSession, newName.trim());
      showToast({ severity: 'success', message: 'Chat renamed' });
    }
    setRenameDialogOpen(false);
    setEditingSession(null);
  };

  const handleRegenerateTitle = async () => {
    const id = editingSession;
    setRenameDialogOpen(false);
    setEditingSession(null);
    if (!id) return;
    showToast({ severity: 'info', message: 'Regenerating title…' });
    try {
      await regenerateTitle(id);
      showToast({ severity: 'success', message: 'Title regenerated' });
    } catch (e) {
      showToast({ severity: 'error', message: e instanceof Error ? e.message : 'Failed to regenerate title' });
    }
  };

  const handleDelete = async (id: string) => {
    // Direct delete — the single-session confirm dialog was removed (friction).
    // Batch delete is the only remaining dialog.
    try {
      await deleteSession(id);
      // No list reset: the message list is a per-session query keyed by id —
      // a deleted session simply stops being queried (and its cache entry is
      // garbage-collected).
      showToast({ severity: 'success', message: 'Chat deleted' });
    } catch {
      showToast({ severity: 'error', message: 'Failed to delete chat' });
    }
  };

  const handleSessionClick = (id: string) => {
    switchSession(id);
  };

  // ── Multi-select ─────────────────────────────────────────────────────────
  const handleToggleSelectMode = () => {
    if (selectMode) {
      setSelectMode(false);
      setSelectedIds([]);
    } else {
      setSelectMode(true);
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds([]);
  };

  const handleBatchDeleteConfirm = async () => {
    const ids = selectedIds;
    if (ids.length === 0) {
      setDeleteDialogOpen(false);
      return;
    }
    try {
      await deleteSessions(ids);
      // No list reset: the message list is a per-session query keyed by id —
      // a deleted session simply stops being queried (and its cache entry is
      // garbage-collected).
      showToast({ severity: 'success', message: `${ids.length} ${ids.length === 1 ? 'chat' : 'chats'} deleted` });
    } catch {
      showToast({ severity: 'error', message: 'Failed to delete chats' });
    } finally {
      setDeleteDialogOpen(false);
      exitSelectMode();
    }
  };

  const handleBatchDeleteCancel = () => {
    setDeleteDialogOpen(false);
    exitSelectMode();
  };

  // ── Categories (create / edit / delete / move) ───────────────────────────
  const submitCategoryDialog = async (name: string, content: CategoryContentInput) => {
    const { category } = categoryDialog;
    let targetId: string;
    try {
      if (category) {
        await renameCategory(category.id, name);
        targetId = category.id;
      } else {
        targetId = (await createCategory(name)).id;
      }
    } catch {
      showToast({ severity: 'error', message: category ? 'Failed to rename category' : 'Failed to create category' });
      return;
    }
    try {
      // A separate try/catch: this is the one call that can fail for a
      // reason worth showing verbatim (the active-classify cap), distinct
      // from the generic create/rename failure above.
      await setCategoryContent(targetId, content);
      showToast({ severity: 'success', message: category ? 'Category updated' : 'Category created' });
      setCategoryDialog({ open: false, category: null });
    } catch (e) {
      showToast({ severity: 'error', message: e instanceof Error ? e.message : 'Failed to update category' });
    }
  };

  const runAutoclassify = async (total: number) => {
    let checkedTotal = 0;
    let assignedTotal = 0;
    try {
      if (total <= CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD) {
        const result = await classifyAll();
        checkedTotal = result.checked;
        assignedTotal = result.assigned;
      } else {
        setApplyFilterProgress({ processed: 0, total });
        // Batches run sequentially (each `await`ed before the next fires) so
        // the DB never sees overlapping transactions; each batch's result
        // bumps the progress bar the dialog is showing. A batch that assigned
        // anything makes the main broadcast `sessions`, so the list refetches
        // on its own (cheap, local SQLite) — there is no manual reload.
        while (true) {
          const result = await classifyAll(CATEGORY_CLASSIFY_APPLY_BATCH_SIZE);
          checkedTotal += result.checked;
          assignedTotal += result.assigned;
          setApplyFilterProgress({ processed: checkedTotal, total });
          if (result.checked < CATEGORY_CLASSIFY_APPLY_BATCH_SIZE) break;
        }
      }
      showToast({ severity: 'success', message: `${assignedTotal} of ${checkedTotal} chats classified` });
    } catch {
      showToast({ severity: 'error', message: 'Failed to classify chats' });
    } finally {
      setApplyFilterProgress(null);
      setAutoclassifyDialogOpen(false);
    }
  };

  const handleAutoclassify = () => {
    const unassignedCount = sessions.filter((s) => s.categoryId === null).length;
    if (unassignedCount <= CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD) {
      void runAutoclassify(unassignedCount);
      return;
    }
    setAutoclassifyDialogOpen(true);
  };

  const handleAutoclassifyConfirm = () => {
    void runAutoclassify(sessions.filter((s) => s.categoryId === null).length);
  };

  const handleCategoryEdit = (category: Category) => {
    setCategoryDialog({ open: true, category });
  };

  const handleCategoryDelete = (category: Category) => {
    // Count from the UNFILTERED displayed sessions — the dialog text stays
    // right even while a search is active.
    setDeleteTarget({ category, sessionCount: sessions.filter((s) => s.categoryId === category.id).length });
  };

  const handleDeleteCategoryConfirm = async (mode: 'with-sessions' | 'only') => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await deleteCategory(target.category.id, mode);
      // When the deleted category held the active session, the navigation
      // cleanup nulls activeSessionId — the message list (useMessages) is
      // keyed off it, so the window goes empty by construction. The list
      // itself re-reads via the main's `sessions` broadcast.
      showToast({
        severity: 'success',
        message: mode === 'with-sessions' ? 'Category and its chats deleted' : 'Category deleted',
      });
    } catch {
      showToast({ severity: 'error', message: 'Failed to delete category' });
    }
  };

  const handleTogglePin = async (sessionId: string, pinned: boolean) => {
    try {
      await setSessionPinned(sessionId, pinned);
      showToast({ severity: 'success', message: pinned ? 'Chat pinned' : 'Chat unpinned' });
    } catch {
      showToast({ severity: 'error', message: pinned ? 'Failed to pin chat' : 'Failed to unpin chat' });
    }
  };

  const handleMoveToCategory = async (sessionId: string, categoryId: string | null) => {
    try {
      await setSessionCategory(sessionId, categoryId);
      showToast({
        severity: 'success',
        message: categoryId ? 'Chat moved to category' : 'Chat moved to top level',
      });
    } catch {
      showToast({ severity: 'error', message: 'Failed to move chat' });
    }
  };

  /**
   * Header click — toggles the persisted collapse state (schema v12).
   * Toggles off the DISPLAYED (`effectiveCollapsed`) state, not the raw
   * `category.collapsed` — while a search auto-expands a collapsed
   * category, `category.collapsed` is still `true`, so inverting IT
   * directly would silently flip the persisted flag to "expanded" (a click
   * that visually did nothing while searching would permanently un-collapse
   * the category once the query clears).
   */
  const handleToggleCollapse = (category: Category, effectiveCollapsed: boolean) => {
    setCategoryCollapsed(category.id, !effectiveCollapsed).catch(() => {
      showToast({ severity: 'error', message: 'Failed to update category' });
    });
  };

  const allCategoriesCollapsed = categories.every((c) => c.collapsed);

  const handleSetAllCollapsed = (collapsed: boolean) => {
    setAllCategoriesCollapsed(categories, collapsed).catch(() => {
      showToast({ severity: 'error', message: 'Failed to update categories' });
    });
  };

  // ── Drag & drop reorder (native HTML5 events; full id list over IPC) ───
  const handleRowDragStart = (id: string) => {
    // Multi-select DnD (Q4): dragging a SELECTED row in select mode moves
    // the whole selection, ordered by DISPLAY position (top block first,
    // then each category — the order the user sees; click order of
    // selectedIds is irrelevant). Unselected row → just that row.
    let sourceIds = [id];
    if (selectMode && selectedIds.includes(id)) {
      const { pinnedSessions: pinned, topLevelSessions: top, groups: catGroups } = buildSessionGroups(sessions, categories);
      const byPos = new Map([...pinned, ...top, ...catGroups.flatMap((g) => g.sessions)].map((s, pos) => [s.id, pos]));
      sourceIds = [...selectedIds].sort((a, b) => (byPos.get(a) ?? 0) - (byPos.get(b) ?? 0));
    }
    setDrag({ kind: 'session', sourceIds, overId: id, edge: 'bottom' });
  };

  const handleRowDragOver = (id: string, e: React.DragEvent) => {
    if (!drag || drag.kind !== 'session') return; // cross-kind drags are no-ops
    e.preventDefault(); // required to allow the drop
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const edge = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
    setDrag((prev) => (prev && prev.kind === 'session' && (prev.overId !== id || prev.edge !== edge) ? { ...prev, overId: id, edge } : prev));
  };

  /**
   * Shared by row-drop and header-drop: applies a session move.
   * `targetCategoryId` is the destination list (a row's `categoryId`,
   * `null` = top level); `next` is the complete flat order after the move.
   * Category changes happen first (sequential — the store repositions per
   * move), then the final full-order write (the DB renumbers 0..n-1;
   * grouping filters by categoryId so global order is safe).
   */
  const applySessionMove = async (sources: string[], next: Session[], targetCategoryId: string | null) => {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    // Normalize nullish — a session without a category is `null` (the type
    // contract) but the comparison must not treat `undefined` as a change.
    const moving = sources.filter((sid) => (byId.get(sid)?.categoryId ?? null) !== (targetCategoryId ?? null));
    // No-op drop — same flat order AND no category change: no IPC. (A
    // cross-category move can keep the flat order intact and still change
    // the grouping.)
    if (moving.length === 0 && next.map((s) => s.id).join('|') === sessions.map((s) => s.id).join('|')) return;
    try {
      for (const sid of moving) {
        await setSessionCategory(sid, targetCategoryId);
      }
      await reorderSessions(next.map((s) => s.id));
      if (moving.length === 1) {
        showToast({ severity: 'success', message: targetCategoryId ? 'Chat moved to category' : 'Chat moved to top level' });
      } else if (moving.length > 1) {
        showToast({ severity: 'success', message: `${moving.length} chats moved` });
      }
      // A move relocates the selected sessions, it doesn't remove them —
      // select mode and the selection both survive so the user can keep
      // acting on the same chats (e.g. move them again, then delete them).
    } catch {
      showToast({ severity: 'error', message: moving.length === 0 ? 'Failed to reorder chats' : 'Failed to move chats' });
    }
  };

  const handleRowDrop = async (id: string, e: React.DragEvent) => {
    e.preventDefault();
    const final = drag;
    setDrag(null);
    if (!final || final.kind !== 'session') return; // cross-kind
    const sources = final.sourceIds;
    if (sources.includes(id)) return; // self-drop (incl. a selection dropped on one of its own rows)
    const targetIndex = sessions.findIndex((s) => s.id === id);
    if (targetIndex === -1) return;
    const target = sessions[targetIndex];
    // Pinned chats only reorder among themselves; they never mix with the rest.
    const byPinned = new Map(sessions.map((s) => [s.id, s.pinned]));
    if (sources.some((sid) => byPinned.get(sid) !== target.pinned)) return;
    // Insert position relative to the target AFTER the sources are
    // removed (shrink by the sources that preceded it in the flat list).
    const sourcesBeforeTarget = sources.filter(
      (sid) => sessions.findIndex((s) => s.id === sid) < targetIndex,
    ).length;
    const adjusted = targetIndex - sourcesBeforeTarget;
    const insertAt = final.edge === 'top' ? adjusted : adjusted + 1;
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const sourceSessions = sources.map((sid) => byId.get(sid)).filter((s): s is Session => Boolean(s));
    const others = sessions.filter((s) => !sources.includes(s.id));
    const next: Session[] = [
      ...others.slice(0, insertAt),
      ...sourceSessions,
      ...others.slice(insertAt),
    ];
    await applySessionMove(sources, next, target.categoryId ?? null);
  };

  const handleRowDragEnd = () => {
    setDrag(null);
  };

  // Category-header drag — same interaction as rows, over `categories`.
  const handleCategoryDragStart = (id: string) => {
    setDrag({ kind: 'category', sourceIds: [id], overId: id, edge: 'bottom' });
  };

  const handleCategoryDragOver = (id: string, e: React.DragEvent) => {
    if (!drag) return;
    e.preventDefault(); // required to allow the drop
    if (drag.kind === 'category') {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const edge = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
      setDrag((prev) => (prev && prev.kind === 'category' && (prev.overId !== id || prev.edge !== edge) ? { ...prev, overId: id, edge } : prev));
    } else {
      // Session drag over a header — a single "move to end" target, no edge.
      setDrag((prev) => (prev && prev.kind === 'session' && prev.overId !== id ? { ...prev, overId: id, edge: 'bottom' } : prev));
    }
  };

  const handleCategoryDrop = async (id: string, e: React.DragEvent) => {
    e.preventDefault();
    const final = drag;
    setDrag(null);
    if (!final) return;
    if (final.kind === 'category') {
      // Category reorder — the existing logic, reading the single source
      // id from sourceIds[0].
      if (final.sourceIds[0] === id) return; // self-drop
      const from = categories.findIndex((c) => c.id === final.sourceIds[0]);
      const targetIndex = categories.findIndex((c) => c.id === id);
      if (from === -1 || targetIndex === -1) return;
      const insertAt = final.edge === 'top' ? targetIndex : targetIndex + 1;
      const to = insertAt > from ? insertAt - 1 : insertAt;
      const next = reorderList(categories, from, to);
      if (next.map((c) => c.id).join('|') === categories.map((c) => c.id).join('|')) {
        return; // no-op drop — no IPC
      }
      reorderCategories(next.map((c) => c.id)).catch(() => {
        showToast({ severity: 'error', message: 'Failed to reorder categories' });
      });
    } else {
      // Session drag dropped on a header → end of this category (no edge —
      // a header has no top/bottom insertion point). All sources move.
      const sources = final.sourceIds;
      const byId = new Map(sessions.map((s) => [s.id, s]));
      const sourceSessions = sources.map((sid) => byId.get(sid)).filter((s): s is Session => Boolean(s));
      const others = sessions.filter((s) => !sources.includes(s.id));
      let insertAt = others.length; // empty list → tail (grouping places it under the header by categoryId)
      for (let i = others.length - 1; i >= 0; i--) {
        if (others[i].categoryId === id) { insertAt = i + 1; break; }
      }
      const next: Session[] = [
        ...others.slice(0, insertAt),
        ...sourceSessions,
        ...others.slice(insertAt),
      ];
      await applySessionMove(sources, next, id);
    }
  };

  const handleCategoryDragEnd = () => {
    setDrag(null);
  };

  /**
   * Fallback "move to top level" drop target, rendered only while
   * `topLevelSessions` is empty. Every other drop-to-top-level path
   * (`handleRowDrop`) infers `targetCategoryId: null` from the row being
   * dropped ON — with zero top-level rows there is nowhere to drop, so a
   * session dragged out of a category has no way back to the top level.
   */
  const handleTopLevelDragOver = (e: React.DragEvent) => {
    if (!drag || drag.kind !== 'session') return; // cross-kind drags are no-ops
    e.preventDefault(); // required to allow the drop
    setDrag((prev) =>
      prev && prev.kind === 'session' && prev.overId !== TOP_LEVEL_DROP_ID
        ? { ...prev, overId: TOP_LEVEL_DROP_ID, edge: 'bottom' }
        : prev,
    );
  };

  const handleTopLevelDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    const final = drag;
    setDrag(null);
    if (!final || final.kind !== 'session') return; // cross-kind
    const sources = final.sourceIds;
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const sourceSessions = sources.map((sid) => byId.get(sid)).filter((s): s is Session => Boolean(s));
    const others = sessions.filter((s) => !sources.includes(s.id));
    // Only rendered while topLevelSessions is empty, so the front of the
    // flat order is unambiguously "the top level" — no existing top-level
    // row to interleave with.
    const next: Session[] = [...sourceSessions, ...others];
    await applySessionMove(sources, next, null);
  };

  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const contentHitById = useMemo(
    () => new Map<string, SessionSearchHit>(contentHits.map((h) => [h.sessionId, h])),
    [contentHits],
  );
  const filteredSessions = normalizedSearchQuery
    ? sessions.filter(
        (session) =>
          session.name.toLocaleLowerCase().includes(normalizedSearchQuery) ||
          contentHitById.has(session.id),
      )
    : sessions;

  // Sidebar grouping — pure util over the (search-filtered) list. Search
  // filters within groups; every category header stays visible.
  const { pinnedSessions, topLevelSessions, groups } = useMemo(
    () => buildSessionGroups(filteredSessions, categories),
    [filteredSessions, categories],
  );

  // One pass folding in each group's DISPLAYED collapse state — auto-expanded
  // (visually only) while a search matches a session inside it, otherwise the
  // persisted `category.collapsed`. Both rendering and "select all" below
  // read this so they never disagree about what a collapsed group hides.
  const groupsWithVisibility = useMemo(
    () =>
      groups.map((g) => ({
        ...g,
        effectiveCollapsed: trimmedQuery && g.sessions.length > 0 ? false : g.category.collapsed,
      })),
    [groups, trimmedQuery],
  );

  // "Move to category" submenu options — `null` = "No category" (top level).
  const moveToCategoryOptions = useMemo<Array<{ id: string | null; name: string }>>(
    () => [{ id: null, name: 'No category' }, ...categories.map((c) => ({ id: c.id, name: c.name }))],
    [categories],
  );

  // Select-all (Q: search + bulk select): "select all" targets whatever is
  // currently RENDERED — every visible session when there's no query (a
  // session hidden inside a collapsed category is excluded), only the
  // visible search-matching ones while a query is active.
  const filteredIds = useMemo(
    () => [
      ...pinnedSessions.map((s) => s.id),
      ...topLevelSessions.map((s) => s.id),
      ...groupsWithVisibility
        .filter((g) => !g.effectiveCollapsed)
        .flatMap((g) => g.sessions.map((s) => s.id)),
    ],
    [pinnedSessions, topLevelSessions, groupsWithVisibility],
  );
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every((id) => selectedIds.includes(id));
  const someFilteredSelected = filteredIds.some((id) => selectedIds.includes(id));
  const handleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const allSelected = filteredIds.length > 0 && filteredIds.every((id) => prev.includes(id));
      return allSelected
        ? prev.filter((id) => !filteredIds.includes(id))
        : Array.from(new Set([...prev, ...filteredIds]));
    });
  };

  const renderSessionRow = (session: Session, indented: boolean) => (
    <SessionRow
      key={session.id}
      session={session}
      isActive={session.id === activeSessionId}
      isGenerating={isSessionGenerating(session.id) && session.id === activeSessionId}
      isBackgroundGenerating={isBackgroundGenerating(session.id)}
      hasPendingResponse={hasPendingResponse(session.id)}
      onSelect={handleSessionClick}
      onRename={handleRename}
      onDelete={handleDelete}
      selectMode={selectMode}
      selected={selectedIds.includes(session.id)}
      onToggleSelect={handleToggleSelect}
      searchSnippet={contentHitById.get(session.id)?.snippet ?? null}
      isDragSource={drag?.kind === 'session' && drag.sourceIds.includes(session.id)}
      dragIndicator={drag && drag.kind === 'session' && drag.overId === session.id ? drag.edge : null}
      moveToCategoryOptions={moveToCategoryOptions}
      onMoveToCategory={handleMoveToCategory}
      onTogglePin={handleTogglePin}
      indented={indented}
      onDragStartRow={handleRowDragStart}
      onDragOverRow={handleRowDragOver}
      onDropRow={handleRowDrop}
      onDragEndRow={handleRowDragEnd}
    />
  );

  // ── Collapsed: 48 px icon strip (desktop-only by construction — App hides
  // the whole column when sidebarOpen === false on mobile) ─────────────────
  if (!sidebarOpen) {
    return (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          height: '100%',
          width: '100%',
          px: 0.5,
          py: 1,
          gap: 1,
        }}
      >
        <IconButton size="small" onClick={toggleSidebar} aria-label="Expand chats">
          <ChevronRightIcon fontSize="small" />
        </IconButton>
        <IconButton size="small" onClick={handleNewChat} aria-label="New chat">
          <AddIcon fontSize="small" />
        </IconButton>
        <Divider orientation="vertical" sx={{ flexGrow: 1, height: 0 }} />
        <CollapsedSessionList
          sessions={[...sessions.filter((s) => s.pinned), ...sessions.filter((s) => !s.pinned)]}
          activeSessionId={activeSessionId}
          isGenerating={(id) => isSessionGenerating(id) || isBackgroundGenerating(id)}
          onSelect={handleSessionClick}
        />
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      <Box sx={{ px: 1.5, pt: 1.5, pb: 1 }}>
        <Button
          fullWidth
          variant="contained"
          onClick={handleNewChat}
          startIcon={<AddIcon fontSize="small" />}
          aria-label="New chat"
          sx={{ justifyContent: 'flex-start', mb: 1.25 }}
        >
          New chat
        </Button>
        <TextField
          fullWidth
          size="small"
          placeholder="Search chats..."
          value={searchQuery}
          onChange={handleSearchChange}
          inputProps={{ 'aria-label': 'Search chats' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ '& .MuiInputBase-input': { py: 0.75 } }}
        />
      </Box>

      <Divider />

      {/* Header action row: select-all / "Chats" label + add-category / select / delete-selected / collapse */}
      <Box sx={{ px: 1.5, pt: 1.25, display: 'flex', alignItems: 'center', gap: 0.5 }}>
        {selectMode && (
          <Checkbox
            size="small"
            checked={allFilteredSelected}
            indeterminate={someFilteredSelected && !allFilteredSelected}
            disabled={filteredIds.length === 0}
            onChange={handleSelectAllFiltered}
            inputProps={
              {
                'data-testid': 'select-all-checkbox',
                'aria-label': trimmedQuery ? 'Select all matching chats' : 'Select all chats',
              } as React.InputHTMLAttributes<HTMLInputElement>
            }
            sx={{ p: 0.25 }}
          />
        )}
        <Typography
          variant="overline"
          sx={{ mr: 'auto', color: 'text.secondary', letterSpacing: '0.12em' }}
        >
          Chats
        </Typography>
        {selectMode && (
          <Tooltip title="Delete selected chats">
            <span>
              <IconButton
                size="small"
                onClick={() => setDeleteDialogOpen(true)}
                aria-label="Delete selected chats"
                color="error"
                disabled={selectedIds.length === 0}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        )}
        <Tooltip title={selectMode ? 'Exit selection' : 'Select chats'}>
          <IconButton
            size="small"
            onClick={handleToggleSelectMode}
            aria-label="Select chats"
            color={selectMode ? 'primary' : 'default'}
          >
            <ChecklistIcon fontSize="small" />
          </IconButton>
        </Tooltip>

        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.5 }} />

        <Tooltip title="New category">
          <IconButton
            size="small"
            onClick={() => setCategoryDialog({ open: true, category: null })}
            aria-label="Add category"
            data-testid="add-category-button"
          >
            <CreateNewFolderOutlinedIcon fontSize="small" />
          </IconButton>
        </Tooltip>

        {categories.length > 0 && (
          <Tooltip title={allCategoriesCollapsed ? 'Expand all categories' : 'Collapse all categories'}>
            <IconButton
              size="small"
              onClick={() => handleSetAllCollapsed(!allCategoriesCollapsed)}
              aria-label={allCategoriesCollapsed ? 'Expand all categories' : 'Collapse all categories'}
              data-testid="toggle-all-categories"
            >
              {allCategoriesCollapsed ? (
                <UnfoldMoreIcon fontSize="small" />
              ) : (
                <UnfoldLessIcon fontSize="small" />
              )}
            </IconButton>
          </Tooltip>
        )}

        {autoClassifyReady && categories.some((c) => c.autoClassifyActive) && (
          <Tooltip title="Autoclassify chats">
            <IconButton
              size="small"
              onClick={handleAutoclassify}
              aria-label="Autoclassify"
              data-testid="autoclassify-button"
            >
              <AutoAwesomeIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}

        <Divider orientation="vertical" flexItem sx={{ mx: 0.5, my: 0.5 }} />

        <Tooltip title="Hide chat list">
          <IconButton size="small" onClick={toggleSidebar} aria-label="Collapse chats">
            <ChevronLeftIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      <List sx={{ flexGrow: 1, overflow: 'auto', px: 0.5, pt: 0.5 }}>
        {/* Empty state — the combined condition: no top-level sessions AND no
            category blocks. While categories exist, their headers stay
            visible even for a zero-match search, so "No chats found" must
            not render alongside live headers. */}
        {pinnedSessions.length === 0 && topLevelSessions.length === 0 && groups.length === 0 && (
          <ListItem>
            <ListItemText
              primaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              secondaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              primary={searchQuery ? 'No chats found' : 'No chats yet'}
              secondary={searchQuery ? 'Try a different search' : 'Create a new chat to get started'}
            />
          </ListItem>
        )}

        {pinnedSessions.map((session) => renderSessionRow(session, false))}
        {topLevelSessions.map((session) => renderSessionRow(session, false))}

        {/* Fallback drop target so a session can be dragged OUT of a category
            back to the top level even when no top-level row currently exists
            to drop onto (every other top-level drop is inferred from the
            hovered row — see handleRowDrop). Invisible at rest; a thin
            highlighted strip only while a session drag is over it. */}
        {topLevelSessions.length === 0 && (
          <Box
            data-testid="top-level-drop-zone"
            onDragOver={handleTopLevelDragOver}
            onDrop={handleTopLevelDrop}
            sx={{
              height: 28,
              mx: 1,
              borderRadius: 1,
              ...(drag?.kind === 'session' && drag.overId === TOP_LEVEL_DROP_ID
                ? { border: '2px dashed', borderColor: 'primary.main' }
                : drag?.kind === 'session'
                  ? { border: '2px dashed', borderColor: 'divider' }
                  : {}),
            }}
          />
        )}

        {groupsWithVisibility.map(({ category, sessions: groupSessions, effectiveCollapsed }) => (
          <React.Fragment key={category.id}>
            <CategoryHeader
              category={category}
              collapsed={effectiveCollapsed}
              onToggleCollapse={() => handleToggleCollapse(category, effectiveCollapsed)}
              isSessionDropTarget={drag?.kind === 'session' && drag.overId === category.id}
              isDragSource={drag?.kind === 'category' && drag.sourceIds[0] === category.id}
              dragIndicator={drag && drag.kind === 'category' && drag.overId === category.id ? drag.edge : null}
              onEdit={handleCategoryEdit}
              onDelete={handleCategoryDelete}
              onDragStartCategory={handleCategoryDragStart}
              onDragOverCategory={handleCategoryDragOver}
              onDropCategory={handleCategoryDrop}
              onDragEndCategory={handleCategoryDragEnd}
            />
            {!effectiveCollapsed && groupSessions.map((session) => renderSessionRow(session, true))}
          </React.Fragment>
        ))}
      </List>

      <Dialog open={renameDialogOpen} onClose={() => setRenameDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Rename Chat</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="Chat name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={handleRegenerateTitle} sx={{ mr: 'auto' }}>Regenerate title</Button>
          <Button onClick={() => setRenameDialogOpen(false)}>Cancel</Button>
          <Button onClick={handleRenameSubmit} variant="contained">Save</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={deleteDialogOpen} onClose={handleBatchDeleteCancel} maxWidth="sm" fullWidth>
        <DialogTitle>Delete Chats</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete {selectedIds.length} {selectedIds.length === 1 ? 'chat' : 'chats'}? This action cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleBatchDeleteCancel}>Cancel</Button>
          <Button onClick={handleBatchDeleteConfirm} variant="contained" color="error">Delete</Button>
        </DialogActions>
      </Dialog>

      <CategoryDialog
        open={categoryDialog.open}
        onClose={() => setCategoryDialog({ open: false, category: null })}
        category={categoryDialog.category}
        onSubmit={submitCategoryDialog}
      />

      <DeleteCategoryDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        category={deleteTarget?.category ?? null}
        sessionCount={deleteTarget?.sessionCount ?? 0}
        onConfirm={handleDeleteCategoryConfirm}
      />

      <ApplyCategoryFilterDialog
        open={autoclassifyDialogOpen}
        onClose={() => setAutoclassifyDialogOpen(false)}
        unassignedCount={sessions.filter((s) => s.categoryId === null).length}
        progress={applyFilterProgress}
        onConfirm={handleAutoclassifyConfirm}
      />
    </Box>
  );
};

export default Sidebar;

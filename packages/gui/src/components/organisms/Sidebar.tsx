import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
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
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import SearchIcon from '@mui/icons-material/Search';
import DeleteIcon from '@mui/icons-material/Delete';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import SelectAllIcon from '@mui/icons-material/SelectAll';
import CategoryIcon from '@mui/icons-material/Category';
import { useSessions } from '../../hooks/useSessions';
import { useCategories } from '../../hooks/useCategories';
import { searchSessions as dbSearchSessions } from '../../db/client';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useUiStore } from '../../stores/uiStore';
import { nextNewChatNumber } from '../../utils/naming';
import { reorderList } from '../../utils/reorderList';
import { buildSessionGroups } from '../../utils/sessionGroups';
import type { Session, SessionSearchHit, Category } from '../../types';
import SessionRow from '../molecules/SessionRow';
import CollapsedSessionList from '../molecules/CollapsedSessionList';
import CategoryHeader from '../molecules/CategoryHeader';
import CategoryDialog from './CategoryDialog';
import DeleteCategoryDialog from './DeleteCategoryDialog';

/** Debounce for the (async) content search — the synchronous name filter never waits. */
const SEARCH_DEBOUNCE_MS = 300;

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
 * store, no cycle with the settingsStore → sessionStore dynamic import).
 *
 * Search: the name filter is synchronous; the message-CONTENT search is a
 * debounced (300 ms) main-process FTS call, unioned with the name filter,
 * with errors raised through the shared toast queue (`uiStore.showToast`).
 * Search filters WITHIN the grouped view — every category header stays
 * visible while searching.
 *
 * Drag & drop (native HTML5, no library): the local `drag` state carries a
 * `kind: 'session' | 'category'` discriminator — top-level sessions keep the
 * existing `sort_order` reorder, category headers get the same interaction
 * over `categor:reorder`; cross-kind drops are no-ops (no drag-to-assign —
 * assignment is menu-only). In-category session order is `updatedAt DESC`
 * (recency), not user-reorderable.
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
    reorderSessions,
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
  } = useCategories();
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
  // Transient drag view state (same rule as selectMode — NOT a store). The
  // `kind` discriminator keeps session and category drags independent.
  const [drag, setDrag] = useState<{
    kind: 'session' | 'category';
    sourceId: string;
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
  // Never drag a filtered subset — a search result has no unambiguous target
  // list, and select mode redefines the row click. Applies to BOTH kinds of
  // drag (sessions and category headers).
  const dragEnabled = !trimmedQuery && !selectMode;
  useEffect(() => {
    if (!trimmedQuery) return;
    latestContentQuery.current = trimmedQuery;
    const timer = setTimeout(() => {
      dbSearchSessions(trimmedQuery)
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
      const electron = window.electron;
      if (!electron) {
        throw new Error('Electron API not available');
      }
      const nextNumber = nextNewChatNumber(useSessionStore.getState().sessions);
      const session = await createSession('New Chat', '', '', nextNumber); // persisted as `New Chat #${nextNumber}`
      switchSession(session.id);
      showToast({ severity: 'success', message: 'New chat created' });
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

  const handleDelete = async (id: string) => {
    // Direct delete — the single-session confirm dialog was removed (friction).
    // Batch delete is the only remaining dialog.
    const wasActive = useSessionStore.getState().activeSessionId === id;
    try {
      await deleteSession(id);
      if (wasActive) {
        useChatStore.getState().clearChat();
      }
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
    const wasActive = activeSessionId !== null && ids.includes(activeSessionId);
    try {
      await deleteSessions(ids);
      if (wasActive) {
        useChatStore.getState().clearChat();
      }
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
  const submitCategoryDialog = async (name: string) => {
    const { category } = categoryDialog;
    try {
      if (category) {
        await renameCategory(category.id, name);
        showToast({ severity: 'success', message: 'Category renamed' });
      } else {
        await createCategory(name);
        showToast({ severity: 'success', message: 'Category created' });
      }
      setCategoryDialog({ open: false, category: null });
    } catch {
      showToast({ severity: 'error', message: category ? 'Failed to rename category' : 'Failed to create category' });
    }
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
      // When the deleted category held the active session,
      // purgeSessionsFromState (inside the store) nulls activeSessionId and
      // the App effect clears the chat window — no extra clearChat here.
      showToast({
        severity: 'success',
        message: mode === 'with-sessions' ? 'Category and its chats deleted' : 'Category deleted',
      });
    } catch {
      showToast({ severity: 'error', message: 'Failed to delete category' });
    }
  };

  const handleMoveToCategory = async (sessionId: string, categoryId: string | null) => {
    try {
      await useSessionStore.getState().setSessionCategory(sessionId, categoryId);
      showToast({
        severity: 'success',
        message: categoryId ? 'Chat moved to category' : 'Chat moved to top level',
      });
    } catch {
      showToast({ severity: 'error', message: 'Failed to move chat' });
    }
  };

  // ── Drag & drop reorder (native HTML5 events; full id list over IPC) ───
  const handleRowDragStart = (id: string) => {
    if (!dragEnabled) return;
    setDrag({ kind: 'session', sourceId: id, overId: id, edge: 'bottom' });
  };

  const handleRowDragOver = (id: string, e: React.DragEvent) => {
    if (!drag || drag.kind !== 'session') return; // cross-kind drags are no-ops
    e.preventDefault(); // required to allow the drop
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const edge = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
    setDrag((prev) => (prev && prev.kind === 'session' && (prev.overId !== id || prev.edge !== edge) ? { ...prev, overId: id, edge } : prev));
  };

  const handleRowDrop = (id: string, e: React.DragEvent) => {
    e.preventDefault();
    const final = drag;
    setDrag(null);
    if (!final || final.kind !== 'session' || final.sourceId === id) return; // self-drop / cross-kind
    const from = sessions.findIndex((s) => s.id === final.sourceId);
    const targetIndex = sessions.findIndex((s) => s.id === id);
    if (from === -1 || targetIndex === -1) return;
    const insertAt = final.edge === 'top' ? targetIndex : targetIndex + 1;
    const to = insertAt > from ? insertAt - 1 : insertAt;
    const next = reorderList(sessions, from, to);
    if (next.map((s) => s.id).join('|') === sessions.map((s) => s.id).join('|')) {
      return; // no-op drop — no IPC
    }
    reorderSessions(next.map((s) => s.id)).catch(() => {
      showToast({ severity: 'error', message: 'Failed to reorder chats' });
    });
  };

  const handleRowDragEnd = () => {
    setDrag(null);
  };

  // Category-header drag — same interaction as rows, over `categories`.
  const handleCategoryDragStart = (id: string) => {
    if (!dragEnabled) return;
    setDrag({ kind: 'category', sourceId: id, overId: id, edge: 'bottom' });
  };

  const handleCategoryDragOver = (id: string, e: React.DragEvent) => {
    if (!drag || drag.kind !== 'category') return; // cross-kind drags are no-ops
    e.preventDefault(); // required to allow the drop
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const edge = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom';
    setDrag((prev) => (prev && prev.kind === 'category' && (prev.overId !== id || prev.edge !== edge) ? { ...prev, overId: id, edge } : prev));
  };

  const handleCategoryDrop = (id: string, e: React.DragEvent) => {
    e.preventDefault();
    const final = drag;
    setDrag(null);
    if (!final || final.kind !== 'category' || final.sourceId === id) return; // self-drop / cross-kind
    const from = categories.findIndex((c) => c.id === final.sourceId);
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
  };

  const handleCategoryDragEnd = () => {
    setDrag(null);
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
  const { topLevelSessions, groups } = useMemo(
    () => buildSessionGroups(filteredSessions, categories),
    [filteredSessions, categories],
  );

  // "Move to category" submenu options — `null` = "No category" (top level).
  const moveToCategoryOptions = useMemo<Array<{ id: string | null; name: string }>>(
    () => [{ id: null, name: 'No category' }, ...categories.map((c) => ({ id: c.id, name: c.name }))],
    [categories],
  );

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
      isDragSource={drag?.kind === 'session' && drag.sourceId === session.id}
      dragIndicator={drag && drag.kind === 'session' && drag.overId === session.id ? drag.edge : null}
      moveToCategoryOptions={moveToCategoryOptions}
      onMoveToCategory={handleMoveToCategory}
      indented={indented}
      {...(dragEnabled
        ? {
            onDragStartRow: handleRowDragStart,
            onDragOverRow: handleRowDragOver,
            onDropRow: handleRowDrop,
            onDragEndRow: handleRowDragEnd,
          }
        : {})}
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
          sessions={sessions}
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

      {/* Header action row: "Chats" label + add-category / select / delete-selected / collapse */}
      <Box sx={{ px: 1.5, pt: 1.25, display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Typography
          variant="overline"
          sx={{ mr: 'auto', color: 'text.secondary', letterSpacing: '0.12em' }}
        >
          Chats
        </Typography>
        {selectMode && (
          <IconButton
            size="small"
            onClick={() => setDeleteDialogOpen(true)}
            aria-label="Delete selected chats"
            color="error"
            disabled={selectedIds.length === 0}
          >
            <DeleteIcon fontSize="small" />
          </IconButton>
        )}
        <IconButton
          size="small"
          onClick={handleToggleSelectMode}
          aria-label="Select chats"
          color={selectMode ? 'primary' : 'default'}
        >
          <SelectAllIcon fontSize="small" />
        </IconButton>

        <IconButton
          size="small"
          onClick={() => setCategoryDialog({ open: true, category: null })}
          aria-label="Add category"
          data-testid="add-category-button"
        >
          <CategoryIcon fontSize="small" />
        </IconButton>

        <IconButton size="small" onClick={toggleSidebar} aria-label="Collapse chats">
          <ChevronLeftIcon fontSize="small" />
        </IconButton>
      </Box>

      <List sx={{ flexGrow: 1, overflow: 'auto', px: 0.5, pt: 0.5 }}>
        {/* Empty state — the combined condition: no top-level sessions AND no
            category blocks. While categories exist, their headers stay
            visible even for a zero-match search, so "No chats found" must
            not render alongside live headers. */}
        {topLevelSessions.length === 0 && groups.length === 0 && (
          <ListItem>
            <ListItemText
              primaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              secondaryTypographyProps={{ color: 'text.secondary', variant: 'body2' }}
              primary={searchQuery ? 'No chats found' : 'No chats yet'}
              secondary={searchQuery ? 'Try a different search' : 'Create a new chat to get started'}
            />
          </ListItem>
        )}

        {topLevelSessions.map((session) => renderSessionRow(session, false))}

        {groups.map(({ category, sessions: groupSessions }) => (
          <React.Fragment key={category.id}>
            <CategoryHeader
              category={category}
              isDragSource={drag?.kind === 'category' && drag.sourceId === category.id}
              dragIndicator={drag && drag.kind === 'category' && drag.overId === category.id ? drag.edge : null}
              onEdit={handleCategoryEdit}
              onDelete={handleCategoryDelete}
              {...(dragEnabled
                ? {
                    onDragStartCategory: handleCategoryDragStart,
                    onDragOverCategory: handleCategoryDragOver,
                    onDropCategory: handleCategoryDrop,
                    onDragEndCategory: handleCategoryDragEnd,
                  }
                : {})}
            />
            {groupSessions.map((session) => renderSessionRow(session, true))}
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
    </Box>
  );
};

export default Sidebar;

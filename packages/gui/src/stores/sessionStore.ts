import { create } from 'zustand';
import type { Session, EmbeddingsConfig } from '../types';
import { requireElectron } from '../utils/requireElectron';
import { useChatStore } from './chatStore';
import { isNewChatName, nextForkName } from '../utils/naming';

interface SessionState {
  sessions: Session[];
  activeSessionId: string | null;
  pendingSessionId: string | null;
  isLoading: boolean;
  loadSessions: () => Promise<void>;
  createSession: (name: string, model: string, systemPrompt?: string, number?: number) => Promise<Session>;
  /**
   * Copies a message range from `sourceSessionId` into a brand-new session
   * and switches to it immediately — 'prefix' = "Fork" (start..anchor),
   * 'suffix' = "Split" (anchor..end). The source session is never modified.
   */
  forkSession: (sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix') => Promise<Session>;
  deleteSession: (id: string) => Promise<void>;
  deleteSessions: (ids: string[]) => Promise<void>;
  renameSession: (id: string, name: string) => Promise<void>;
  reorderSessions: (orderedIds: string[]) => Promise<void>;
  /**
   * Reassigns a session to a category (`null` = top level) and repositions
   * it at the END of the destination list's subsequence (mirrors the DB's
   * end-append `sort_order` write). Errors propagate to the caller.
   */
  setSessionCategory: (sessionId: string, categoryId: string | null, embeddingsConfig?: EmbeddingsConfig) => Promise<void>;
  /**
   * Local-only patch for a session the backend auto-assigned during
   * `addMessage` (the DB write already happened inside that IPC call — this
   * only syncs the in-memory list so the sidebar regroups the row, without a
   * full `loadSessions()` round trip on every message). No-ops if the local
   * session no longer has `categoryId === null` (a stale/late result — e.g.
   * the user manually moved it while the IPC call was in flight). Reuses
   * `setSessionCategory`'s exact insert-after-last-of-category splice so
   * local order matches the DB's end-append `sort_order` write.
   */
  applyAutoAssignedCategory: (sessionId: string, categoryId: string) => void;
  /**
   * Removes the given session ids from every piece of session/chat state
   * (list, active/pending, pendingResponses) —
   * the post-delete cleanup, extracted so category deletion can reuse the
   * exact same contract. Pure state update, new arrays/maps. An empty id
   * list is a safe no-op (empty category deleted with its sessions).
   */
  purgeSessionsFromState: (ids: string[]) => void;
  switchSession: (id: string) => void;
  setPendingSessionId: (id: string | null) => void;
  promotePendingToActive: () => void;
  setIsLoading: (loading: boolean) => void;
  recoverInterruptedGenerations: () => Promise<void>;
}

// Single-flight guard for recoverInterruptedGenerations: holds the in-flight
// promise so concurrent calls coalesce onto one run instead of racing the
// per-session read-check-write loop. StrictMode (dev) double-mounts the App
// mount effect → two concurrent calls; real IPC returns deserialized copies,
// so both chains would otherwise snapshot last=`user` before either writes
// and persist TWO `⏹ Generation stopped` markers (violates D-7 idempotency
// under concurrency).
let recoveryInFlight: Promise<void> | null = null;

export const useSessionStore = create<SessionState>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  pendingSessionId: null,
  isLoading: false,

  loadSessions: async () => {
    set({ isLoading: true });
    try {
      const sessions = await requireElectron().getAllSessions();
      let pendingSessionId = get().pendingSessionId;

      // Detect any never-renamed "New Chat" / "New Chat #N" session that is
      // not the active session — recovers a pending session lost across
      // navigation/reload, regardless of which path created it (deferred
      // first-message or the "+" button both use the same naming now).
      if (!pendingSessionId) {
        const orphanNewChat = sessions.find(
          (s) => isNewChatName(s.name) && s.id !== get().activeSessionId
        );
        if (orphanNewChat) {
          pendingSessionId = orphanNewChat.id;
        }
      }

      set({ sessions, pendingSessionId, isLoading: false });
    } catch (e) {
      console.error('Failed to load sessions:', e);
      set({ isLoading: false });
    }
  },

  createSession: async (name: string, model: string, systemPrompt?: string, number?: number) => {
    // D-5: a "New Chat" name is numbered ("New Chat #N") whenever the caller
    // passes a number — both the "+" button and deferred (first-message)
    // creation now always do, via `nextNewChatNumber`, so the name is
    // consistent regardless of which path created the session.
    const finalName = typeof number === 'number' ? `${name} #${number}` : name;
    try {
      const session = await requireElectron().createSession(finalName, model, systemPrompt || '');
      set((state) => ({
        sessions: [session, ...state.sessions],
        // NOTE: activeSessionId is NOT set here.
        // For deferred creation, chatStore sets activeSessionId
        // via switchSession after the pending session is promoted.
        activeSessionId: state.activeSessionId,
      }));
      return session;
    } catch (e) {
      console.error('Failed to create session:', e);
      throw e;
    }
  },

  forkSession: async (sourceSessionId: string, anchorMessageId: string, mode: 'prefix' | 'suffix') => {
    const source = get().sessions.find((s) => s.id === sourceSessionId);
    const newName = nextForkName(get().sessions, source?.name ?? 'Chat', mode === 'prefix' ? 'fork' : 'split');
    try {
      const session = await requireElectron().forkSession(sourceSessionId, anchorMessageId, mode, newName);
      set((state) => ({ sessions: [session, ...state.sessions] }));
      // Unlike createSession (which preserves activeSessionId and leaves the
      // switch to chatStore's deferred-creation dance), fork/split auto-
      // switches immediately — there's no pending-session dance here.
      get().switchSession(session.id);
      return session;
    } catch (e) {
      console.error('Failed to fork session:', e);
      throw e;
    }
  },

  deleteSession: async (id: string) => {
    // Step 1 — abort any in-flight generation BEFORE the DB delete so the
    // post-abort persist path in sendMessage sees the session already gone
    // (no orphaned messages, no crash on the removed row). No-op if the
    // session is not generating.
    useChatStore.getState().abortSession(id);

    await requireElectron().deleteSession(id); // deletes messages (FK) + session row
    get().purgeSessionsFromState([id]);
  },

  // Batch delete: N x the existing `session:delete` channel (no new IPC).
  // Abort ALL in-flight generations BEFORE any DB delete (mirrors the single
  // path's abort-before-delete contract), then ONE state update filtering
  // every id out — all-or-nothing by design (a partial failure leaves the
  // list untouched rather than desyncing it from the DB truth).
  deleteSessions: async (ids: string[]) => {
    if (ids.length === 0) return;

    for (const id of ids) {
      useChatStore.getState().abortSession(id);
    }

    await Promise.all(ids.map((id) => requireElectron().deleteSession(id))); // deletes messages (FK) + session rows
    get().purgeSessionsFromState(ids);
  },

  renameSession: async (id: string, name: string) => {
    await requireElectron().renameSession(id, name);
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, name, updatedAt: Date.now() } : s
      ),
      // Clear pending if renaming the pending session
      pendingSessionId: state.pendingSessionId === id ? null : state.pendingSessionId,
    }));
  },

  reorderSessions: async (orderedIds: string[]) => {
    await requireElectron().reorderSessions(orderedIds); // throws on failure — the caller toasts
    const position = new Map(orderedIds.map((id, index) => [id, index]));
    set((state) => {
      const reordered = state.sessions
        .filter((s) => position.has(s.id))
        .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
      // Sessions NOT in the list (the hidden pending "New Chat") stay at the
      // top — the DB keeps their negative sort_order ahead of the 0..n-1 block.
      const kept = state.sessions.filter((s) => !position.has(s.id));
      return { sessions: [...kept, ...reordered] };
    });
  },

  setSessionCategory: async (sessionId: string, categoryId: string | null, embeddingsConfig?: EmbeddingsConfig) => {
    const updated = await requireElectron().setSessionCategory(sessionId, categoryId, embeddingsConfig); // throws on failure — the caller toasts
    set((state) => {
      const originalIndex = state.sessions.findIndex((s) => s.id === sessionId);
      const others = state.sessions.filter((s) => s.id !== sessionId);
      // Insert after the LAST session sharing the destination categoryId
      // (end of that list's subsequence). Empty destination list → keep the
      // original index: the session is the sole member, and flat position is
      // irrelevant (grouping filters by categoryId).
      let insertAt = originalIndex;
      for (let i = others.length - 1; i >= 0; i--) {
        if (others[i].categoryId === categoryId) { insertAt = i + 1; break; }
      }
      if (insertAt > others.length) insertAt = others.length;
      return { sessions: [...others.slice(0, insertAt), updated, ...others.slice(insertAt)] };
    });
  },

  applyAutoAssignedCategory: (sessionId: string, categoryId: string) => {
    set((state) => {
      const target = state.sessions.find((s) => s.id === sessionId);
      if (!target || target.categoryId !== null) return state;
      const others = state.sessions.filter((s) => s.id !== sessionId);
      // Front of the destination subsequence — mirrors the DB's 'start'
      // placement for auto-assign (`setSessionCategory(..., 'start')`): the
      // newly-matched session should surface first, not get buried under
      // whatever was already in the category. No existing member → append
      // (the session is the sole one either way, so position is moot).
      let insertAt = others.length;
      for (let i = 0; i < others.length; i++) {
        if (others[i].categoryId === categoryId) { insertAt = i; break; }
      }
      const updated = { ...target, categoryId };
      return { sessions: [...others.slice(0, insertAt), updated, ...others.slice(insertAt)] };
    });
  },

  purgeSessionsFromState: (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    set((state) => ({
      sessions: state.sessions.filter((s) => !idSet.has(s.id)),
      activeSessionId: state.activeSessionId !== null && idSet.has(state.activeSessionId) ? null : state.activeSessionId,
      pendingSessionId: state.pendingSessionId !== null && idSet.has(state.pendingSessionId) ? null : state.pendingSessionId,
    }));

    // Clean up chatStore references to the purged sessions (batched).
    const chatState = useChatStore.getState();
    if (ids.some((id) => chatState.pendingResponses.has(id))) {
      const newPending = new Map(chatState.pendingResponses);
      for (const id of ids) {
        newPending.delete(id);
      }
      useChatStore.setState({ pendingResponses: newPending });
    }
  },

  switchSession: (id: string) => {
    set((state) => ({
      activeSessionId: id,
      // Preserve pendingSessionId — user might return to it
      pendingSessionId: state.pendingSessionId,
    }));

    // Viewing a session clears its "background response ready" flag (the
    // sidebar's green dot) — this is now the ONLY pre-TTL way to dismiss it,
    // since there is no separate toast to click.
    const chatState = useChatStore.getState();
    if (chatState.pendingResponses.has(id)) {
      const newPending = new Map(chatState.pendingResponses);
      newPending.delete(id);
      useChatStore.setState({ pendingResponses: newPending });
    }
  },

  setPendingSessionId: (id: string | null) => {
    set({ pendingSessionId: id });
  },

  promotePendingToActive: () => {
    set((state) => ({
      activeSessionId: state.pendingSessionId,
      pendingSessionId: null,
    }));
  },

  setIsLoading: (isLoading: boolean) => {
    set({ isLoading });
  },

  // Marks sessions whose last persisted message is a user message — i.e. the
  // process died (or the stream was interrupted) mid-generation — with a
  // system marker so they never appear to be silently waiting.
  //
  // Precondition: loadSessions() has already run (the merged App mount
  // effect calls this after it resolves).
  //
  // Idempotent: on a second (sequential) run the last message is `system` →
  // no duplicate marker is written.
  //
  // Single-flight: the last-message guard is NOT safe under concurrent runs
  // with deserialized (copy) reads — two concurrent chains would both
  // snapshot last=`user` before either writes → duplicate marker. A call
  // arriving while one is in flight awaits the SAME promise (cleared in
  // `finally`) instead of starting a new chain.
  //
  // Per-session isolation: one failing session must not block the others.
  recoverInterruptedGenerations: () => {
    if (recoveryInFlight) return recoveryInFlight;
    recoveryInFlight = (async () => {
      try {
        const sessions = get().sessions; // loadSessions() has already run (merged App mount effect)
        let markedActive = false;

        for (const session of sessions) {
          try {
            const messages = await requireElectron().getMessages(session.id); // ORDER BY created_at ASC (db.ts)
            if (messages.length === 0) continue; // empty session — nothing to recover
            const last = messages[messages.length - 1];
            if (last.role !== 'user') continue; // invariant: only interrupted generations end with user

            await requireElectron().addMessage({
              id: crypto.randomUUID(),
              sessionId: session.id,
              role: 'system',
              content: '⏹ Generation stopped',
            });

            if (session.id === get().activeSessionId) markedActive = true;
          } catch (e) {
            // Per-session isolation: one corrupt session must not block the others.
            console.error(`Recovery failed for session ${session.id}:`, e);
          }
        }

        // Refresh the open chat window if its session was marked.
        const activeId = get().activeSessionId;
        if (markedActive && activeId) {
          await useChatStore.getState().loadMessages(activeId);
        }
      } finally {
        recoveryInFlight = null;
      }
    })();
    return recoveryInFlight;
  },
}));

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useChatStore } from './chatStore';

/**
 * Navigation state only. The session LIST is backend-owned: the main
 * process's SQLite is the source of truth and the renderer reads it through
 * the `useSessions` TanStack Query hook (mount + the `data:changed`
 * broadcast) — this store deliberately holds no mirror of it (no `sessions`
 * array, no CRUD actions, no splice replicas of DB ordering rules).
 *
 * What remains is the per-window cursor over that list: which session is
 * being viewed (`activeSessionId`, `null` = none selected) and which
 * never-renamed "New Chat" is awaiting its first successful turn
 * (`pendingSessionId` — the deferred first-message session; see
 * chatStore.sendMessage and settleTurn's promotePending).
 *
 * `activeSessionId` is persisted (localStorage, like the layout in `uiStore`)
 * so reopening the window — or restarting — returns to the session being
 * viewed instead of an empty chat. A persisted id whose session no longer
 * exists is cleared by `App` (confirmed with a fresh read). `pendingSessionId`
 * stays transient.
 */

interface SessionState {
  activeSessionId: string | null;
  pendingSessionId: string | null;
  /** Select a session, or pass `null` to clear the selection. */
  switchSession: (id: string | null) => void;
  setPendingSessionId: (id: string | null) => void;
  promotePendingToActive: () => void;
}

export const useSessionStore = create<SessionState>()(persist((set) => ({
  activeSessionId: null,
  pendingSessionId: null,

  switchSession: (id: string | null) => {
    set((state) => ({
      activeSessionId: id,
      // Preserve pendingSessionId — user might return to it.
      pendingSessionId: state.pendingSessionId,
    }));

    // Viewing a session clears its "background response ready" flag (the
    // sidebar's green dot) — this is the ONLY pre-TTL way to dismiss it,
    // since there is no separate toast to click.
    if (id !== null) {
      const chatState = useChatStore.getState();
      if (chatState.pendingResponses.has(id)) {
        const newPending = new Map(chatState.pendingResponses);
        newPending.delete(id);
        useChatStore.setState({ pendingResponses: newPending });
      }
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
}), {
  name: 'lrd-chat-session-nav',
  partialize: (state) => ({ activeSessionId: state.activeSessionId }),
}));

import { create } from 'zustand';
import type {
  Message,
  PendingResponseEntry,
  FileData,
  AttachmentMeta,
  StreamEnvelope,
} from '../types';
import { eventsChannel } from '../utils/eventsChannel';
import { useSessionStore } from './sessionStore';
import { expandCategoryIfCollapsed } from '../hooks/useCategories';
import { fetchSettings } from '../hooks/useBackendSettings';
import { buildContextWindow } from '../utils/messageWindow';
import {
  applyStreamEvent as reduceTurn,
  createTurn,
  isTurnActive,
  isTurnSettled,
  withPreparedTools,
  type TurnState,
} from '../utils/turnReducer';
import { finalizeTurn } from './chat/finalizeTurn';
import { buildTurnContext, persistAttachments } from './chat/turnContext';
import { nextNewChatNumber } from '../utils/naming';
import { useUiStore } from './uiStore';

export { generateSessionTitle, generateTitleWithAI, isTooShortOrGeneric } from './chat/title';

/** Pending-response and toast entries auto-resolve after this TTL. */
const INDICATOR_TTL_MS = 5 * 60 * 1000;

interface IndicatorStateSlice {
  pendingResponses: Map<string, PendingResponseEntry>;
}

/**
 * Pure TTL check: returns the state update that removes pendingResponses
 * entries and the background toast once they are older than the TTL.
 * Returns an empty object when nothing is stale (no set() needed).
 *
 * Pure by design — no store access, no timers — so it can be unit-tested
 * directly; the useAutoResolveIndicators hook applies the returned update
 * on an interval.
 */
export const autoResolveIndicators = (
  state: IndicatorStateSlice,
  now: number = Date.now(),
): Partial<IndicatorStateSlice> => {
  const updates: Partial<IndicatorStateSlice> = {};

  if (state.pendingResponses.size > 0) {
    const fresh = new Map<string, PendingResponseEntry>();
    state.pendingResponses.forEach((entry, sessionId) => {
      if (now - entry.createdAt < INDICATOR_TTL_MS) fresh.set(sessionId, entry);
    });
    if (fresh.size !== state.pendingResponses.size) {
      updates.pendingResponses = fresh;
    }
  }

  return updates;
};

interface ChatState {
  // ── Display state (active session only) ──
  messages: Message[];

  /**
   * In-flight and just-settled generations, one per session — the single
   * source of truth for everything a turn shows: thinking, streaming text,
   * tool chips, artifacts and failure. It replaces the parallel
   * `streamingText` / `isThinking` / `isLoading` / `toolCalls` / `artifacts` /
   * `streamError` / `generatingSessions` fields that had to be kept in sync
   * by hand at every call site.
   */
  turns: Map<string, TurnState>;

  // ── Background responses (per session) ──
  pendingResponses: Map<string, PendingResponseEntry>;

  /**
   * Files staged in the composer but not yet sent. Held here rather than in
   * ChatInput so a produced artifact can be added to the next message
   * without sending one on the user's behalf.
   */
  pendingFiles: File[];
  addPendingFiles: (files: File[]) => void;
  removePendingFile: (index: number) => void;
  clearPendingFiles: () => void;

  /**
   * Text `revertToMessage` hands back to the composer. Held here rather
   * than in `ChatInput`'s local state for the same reason as `pendingFiles`
   * — `MessageBubble` is a sibling of `ChatInput`, not an ancestor, so it
   * cannot set the other component's state directly.
   *
   * `id` is a monotonically increasing token, not just the text: reverting
   * the SAME message twice in a row (revert → resend unchanged → revert
   * again) would otherwise produce two drafts with identical text, and a
   * content-equality check in `ChatInput` would treat the second as
   * already-applied and silently drop it. `ChatInput` never writes back to
   * this field — it only compares the id locally — so there is no
   * "clear after consuming" step and nothing here is ever reset.
   */
  composerDraft: { text: string; id: number } | null;

  // ── Actions ──
  loadMessages: (sessionId: string) => Promise<void>;
  addMessage: (message: Omit<Message, 'createdAt'>) => Promise<Message>;
  sendMessage: (content: string, attachments?: FileData[], reasoningEnabled?: boolean) => Promise<void>;
  /** Applies one main-process stream event. The ONLY stream entry point. */
  applyStreamEvent: (envelope: StreamEnvelope) => void;
  /** `sessionId`, when known, invalidates any in-flight `loadMessages` for it. */
  clearChat: (sessionId?: string) => void;
  stopGeneration: (sessionId?: string) => void;
  abortSession: (sessionId: string) => void;
  /**
   * Deletes `message` and everything after it in its session (in place —
   * unlike `forkSession`'s non-destructive copy), and hands its text back to
   * the composer via `composerDraft`. No-op while that session has an
   * active turn (the caller also disables the triggering button).
   */
  revertToMessage: (message: Message) => Promise<void>;
}

export const useChatStore = create<ChatState>((set, get) => {
  /**
   * Per-session request sequence, guarding `messages` against out-of-order
   * async writes. Two independent call sites can issue a `loadMessages` for
   * the same session (App.tsx on session switch, `finalizeTurn` on settle) —
   * without this, the IPC round-trip that resolves LAST wins even when it was
   * issued first, clobbering a fresher `messages` snapshot with a stale one.
   * Keyed per session (not global) since background sessions keep issuing
   * loads too.
   */
  const messagesSeq = new Map<string, number>();
  const bumpSeq = (sessionId: string): number => {
    const seq = (messagesSeq.get(sessionId) ?? 0) + 1;
    messagesSeq.set(sessionId, seq);
    return seq;
  };

  /**
   * Which session's rows `messages` currently holds — set only once a
   * `loadMessages` actually applies. `App.tsx` switches `activeSessionId`
   * and kicks off `loadMessages` for the new session WITHOUT first clearing
   * `messages`, so there's a window where `activeSessionId` already points
   * at the new session while `messages` still shows the previous one's rows.
   * `addMessage`'s optimistic append must not land in that stale array (it
   * would silently create a hybrid of two sessions' rows) — this is what it
   * checks before appending.
   */
  let messagesSessionId: string | null = null;

  /** Replaces one session's turn; `null` removes it. */
  const putTurn = (sessionId: string, turn: TurnState | null): void => {
    set((state) => {
      const turns = new Map(state.turns);
      if (turn) turns.set(sessionId, turn);
      else turns.delete(sessionId);
      return { turns };
    });
  };

  /** Everything `finalizeTurn` is allowed to touch in this store. */
  const finalizeContext = {
    clearTurn: (sessionId: string) => putTurn(sessionId, null),
    loadMessages: (sessionId: string) => get().loadMessages(sessionId),
    setPendingResponse: (sessionId: string, entry: PendingResponseEntry) =>
      set((state) => ({ pendingResponses: new Map(state.pendingResponses).set(sessionId, entry) })),
    expandCategoryIfCollapsed: (categoryId: string) =>
      expandCategoryIfCollapsed(categoryId),
  };

  return {
    messages: [],
    turns: new Map(),
    pendingResponses: new Map(),
    pendingFiles: [],
    composerDraft: null,

    loadMessages: async (sessionId: string) => {
      const seq = bumpSeq(sessionId);
      try {
        const messages = await eventsChannel().getMessages(sessionId);
        // Discard if a newer operation for this session (another load, or an
        // optimistic `addMessage`) has already landed — this resolved late.
        if (messagesSeq.get(sessionId) !== seq) return;
        // Guard: discard the result if the user switched sessions while this
        // IPC call was in flight — a stale load would overwrite the newly
        // switched session's messages.
        if (useSessionStore.getState().activeSessionId !== sessionId) return;
        messagesSessionId = sessionId;
        set({ messages });
      } catch (e) {
        console.error('Failed to load messages:', e);
      }
    },

    // User messages only — assistant/system messages are persisted by the
    // generation lifecycle (see the policy table in finalizeTurn).
    addMessage: async (message) => {
      const msg = await eventsChannel().addMessage(message);
      // Append when `messages` already holds THIS session's rows, OR when it
      // is currently empty — an empty array belongs to no session, so there
      // is nothing to corrupt (this is what keeps a brand-new chat's first
      // message echoing immediately: right after the deferred-session-create
      // path in `sendMessage`, `messagesSessionId` has not caught up yet, but
      // `messages` is `[]`). Anywhere in between — `messages` non-empty AND
      // for a different session — appending would land on the still-displayed
      // previous session's array, so it is skipped: the in-flight
      // `loadMessages` for the new session will bring `msg` in once it lands.
      if (messagesSessionId === message.sessionId || get().messages.length === 0) {
        set((state) => ({ messages: [...state.messages, msg] }));
        // Invalidate any `loadMessages` still in flight for this session that
        // was issued BEFORE this optimistic append — it would otherwise
        // resolve afterwards with a snapshot missing `msg` and clobber it.
        bumpSeq(message.sessionId);
      }
      return msg;
    },

    /**
     * Starts a turn and returns. Fire-and-forget by design: the turn settles
     * through `applyStreamEvent` → `finalizeTurn`, so nothing here has to
     * await a completion race, and the stream subscription lives once at the
     * app level instead of being wired and torn down per send.
     */
    sendMessage: async (content, attachments, reasoningEnabled) => {
      const sessionStore = useSessionStore.getState();
      let activeSessionId = sessionStore.activeSessionId;

      // (1) Deferred session creation — numbered the same way as the "+"
      // button (`nextNewChatNumber`), so the name is "New Chat #N" regardless
      // of which path created the session. The list is backend-owned, so read
      // it fresh via IPC (this is non-React code and must not import the
      // `useSessions` hook — that would cycle on this store). Orphan
      // detection (App) matches on `isNewChatName`, not an exact string.
      if (!activeSessionId) {
        const pendingSessionId = sessionStore.pendingSessionId;
        if (pendingSessionId) {
          activeSessionId = pendingSessionId;
        } else {
          const list = await eventsChannel().getAllSessions();
          const nextNumber = nextNewChatNumber(list);
          const session = await eventsChannel().createSession(`New Chat #${nextNumber}`, '', '');
          sessionStore.setPendingSessionId(session.id);
          sessionStore.switchSession(session.id);
          activeSessionId = session.id;
        }
      }

      const trimmed = content.trim();
      if ((!trimmed && !attachments?.length) || !activeSessionId) return;

      // The main process owns the settings — read them fresh at send time.
      const settings = await fetchSettings();
      // The model list for the context-window lookup below — the main
      // process's CACHED connection state (a cheap read), never a fresh
      // probe: a send must not pay the /models round trip.
      const connectionState = await eventsChannel().getConnectionState().catch(() => null);
      const models = connectionState?.models ?? [];

      // (2) Persist the user message BEFORE streaming — the session must never
      // end with a bare user question even if the process dies mid-generation.
      const userId = crypto.randomUUID();
      await get().addMessage({ id: userId, sessionId: activeSessionId, role: 'user', content: trimmed });

      // (2b) Persist attachments on the user message; keep the metadata on the
      // in-memory message so the bubble can render chips immediately.
      const paired = await persistAttachments(userId, attachments);
      const attached = paired.map((p) => p.meta).filter((m): m is AttachmentMeta => m !== null);
      if (attached.length > 0) {
        set((state) => ({
          messages: state.messages.map((m) => (m.id === userId ? { ...m, attachments: attached } : m)),
        }));
      }

      // (3) The session may have been deleted while persisting — bail. A
      // fresh read (not the (possibly stale) list cache): the session list is
      // backend-owned and this is non-React code, so confirm via IPC.
      const stillThere = await eventsChannel().getSession(activeSessionId).catch(() => null);
      if (!stillThere) return;

      // (4) Open the turn. From here the answer bubble is on screen.
      const turnId = crypto.randomUUID();
      const sessionId = activeSessionId;
      putTurn(sessionId, createTurn(sessionId, turnId, paired.length > 0 ? 'preparing' : 'pending'));

      // (5) Build the context window from DB history. Prior turns' attachments
      // are resent as multimodal content parts (the model is stateless).
      const { history, preparedTools } = await buildTurnContext({
        sessionId,
        userId,
        content: trimmed,
        attachments,
        paired,
        exposeLocalPaths: settings?.exposeAttachmentPaths ?? true,
        fallbackMessages: get().messages,
        onPreparingChange: (preparing) => {
          const turn = get().turns.get(sessionId);
          if (turn?.turnId === turnId) putTurn(sessionId, { ...turn, status: preparing ? 'preparing' : 'pending' });
        },
      });

      // The user may have stopped or deleted the session while preparing.
      const openTurn = get().turns.get(sessionId);
      if (openTurn?.turnId !== turnId) return;
      putTurn(sessionId, withPreparedTools(openTurn, preparedTools));

      const { window: contextWindow } = buildContextWindow(
        settings?.systemPrompt ?? '',
        history,
        settings?.contextTokens ??
          models.find((m) => m.id === settings?.selectedModel || m.name === settings?.selectedModel)
            ?.maxContextTokens,
        settings?.maxTokens ?? 0,
      );

      // Connection/generation settings are main-process-owned — the stream
      // call carries only the turn identity, the pre-built context window,
      // and the per-turn reasoning override.
      eventsChannel().streamMessage(
        sessionId,
        turnId,
        contextWindow,
        reasoningEnabled,
      );
    },

    /**
     * The whole stream state machine: look the turn up, reduce, and settle it
     * on a terminal event. Events for a session with no open turn, or from a
     * superseded turn, are dropped — that is what makes concurrent
     * generations in different sessions safe without per-send filtering.
     */
    applyStreamEvent: (envelope) => {
      const turn = get().turns.get(envelope.sessionId);
      if (!turn || turn.turnId !== envelope.turnId) return;

      const next = reduceTurn(turn, envelope);
      if (next === turn) return;
      putTurn(envelope.sessionId, next);

      if (isTurnSettled(next)) {
        void finalizeTurn(next, finalizeContext);
      }
    },

    /**
     * Aborts a SPECIFIC session's turn (IPC + local settlement). No-op for
     * sessions with nothing in flight; other sessions are unaffected.
     */
    abortSession: (sessionId: string) => {
      const turn = get().turns.get(sessionId);
      if (!isTurnActive(turn) || !turn) return;

      eventsChannel().abortStream(sessionId);

      const aborted: TurnState = { ...turn, status: 'aborted' };
      putTurn(sessionId, aborted);
      void finalizeTurn(aborted, finalizeContext);
    },

    // Stop the active session's generation (stop-button context), or an
    // explicitly given session.
    stopGeneration: (sessionId?: string) => {
      const activeId = useSessionStore.getState().activeSessionId;
      const targetId = sessionId ?? (activeId && get().turns.has(activeId) ? activeId : null);
      if (!targetId) return;
      get().abortSession(targetId);
    },

    // Display state ONLY — never generation state. Sole call site: the Sidebar
    // delete flow when the deleted session was active. Other sessions'
    // in-flight generations are untouched by construction.
    clearChat: (sessionId?: string) => {
      if (sessionId) bumpSeq(sessionId);
      messagesSessionId = null;
      set({ messages: [] });
    },

    addPendingFiles: (files: File[]) => set((state) => ({ pendingFiles: [...state.pendingFiles, ...files] })),

    removePendingFile: (index: number) =>
      set((state) => ({ pendingFiles: state.pendingFiles.filter((_, i) => i !== index) })),

    clearPendingFiles: () => set({ pendingFiles: [] }),

    revertToMessage: async (message: Message) => {
      if (isTurnActive(get().turns.get(message.sessionId))) return;
      try {
        await eventsChannel().deleteMessagesFrom(message.sessionId, message.id);
        if (messagesSessionId === message.sessionId) {
          set((state) => {
            const index = state.messages.findIndex((m) => m.id === message.id);
            return index === -1 ? {} : { messages: state.messages.slice(0, index) };
          });
        }
        // Invalidate any `loadMessages` still in flight for this session,
        // same reasoning as `addMessage`'s optimistic-append guard.
        bumpSeq(message.sessionId);
        set((state) => ({
          composerDraft: { text: message.content, id: (state.composerDraft?.id ?? 0) + 1 },
        }));
      } catch (e) {
        console.error('Failed to revert:', e);
        useUiStore.getState().showToast({ severity: 'error', message: 'Failed to revert' });
      }
    },
  };
});

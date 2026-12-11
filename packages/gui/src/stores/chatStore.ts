import { create } from 'zustand';
import type {
  Message,
  PendingResponseEntry,
  FileData,
  StreamEnvelope,
} from '../types';
import { eventsChannel } from '../utils/eventsChannel';
import { queryClient } from '../utils/queryClient';
import { messagesQueryKey } from '../hooks/useMessages';
import { useSessionStore } from './sessionStore';
import { expandCategoryIfCollapsed } from '../hooks/useCategories';
import { fetchSettings } from '../hooks/useSettings';
import { buildContextWindow } from '../utils/messageWindow';
import {
  applyStreamEvent as reduceTurn,
  createTurn,
  isTurnActive,
  withPreparedTools,
  type TurnState,
} from '@lrd-chat/shared/turn';
import { settleTurn } from './chat/settleTurn';
import { buildTurnContext, persistAttachments, type PairedAttachment } from './chat/turnContext';
import { appendToLastUserMessage, buildRetrySuffix, findRetryableTurn } from '../utils/retry';
import { nextNewChatNumber } from '../utils/naming';
import { useUiStore } from './uiStore';
import { STOPPED_MARKER } from '@lrd-chat/shared/constants';

/** Longest `sendMessage` waits for the previous turn's `settled` before dropping it. */
const SETTLE_WAIT_MS = 5000;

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
  /**
   * In-flight and just-settled generations, one per session — the single
   * source of truth for everything a turn shows: thinking, streaming text,
   * tool chips, artifacts and failure. It replaces the parallel
   * `streamingText` / `isThinking` / `isLoading` / `toolCalls` / `artifacts` /
   * `streamError` / `generatingSessions` fields that had to be kept in sync
   * by hand at every call site.
   *
   * The persisted message LIST is not here: it is a TanStack Query cache
   * (`useMessages`, key `['messages', sessionId]`) refreshed by the main
   * process's `data:changed` broadcast — no renderer-side mirror.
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
  sendMessage: (content: string, attachments?: FileData[], reasoningEnabled?: boolean) => Promise<void>;
  /**
   * Re-runs the last user message after a failed/stopped turn: drops the
   * partial answer + marker rows, adds NO user row, and hands the model the
   * tool results the interrupted attempt already obtained (never stored).
   */
  retryLastTurn: (reasoningEnabled?: boolean) => Promise<void>;
  /** Applies one main-process stream event. The ONLY stream entry point. */
  applyStreamEvent: (envelope: StreamEnvelope) => void;
  stopGeneration: (sessionId?: string) => void;
  abortSession: (sessionId: string) => void;
  /**
   * Deletes `message` and everything after it in its session (in place —
   * unlike `forkSession`'s non-destructive copy), and hands its text back to
   * the composer via `composerDraft`. The displayed list shrinks via the
   * main process's `messages` broadcast, not a local slice. No-op while that
   * session has an active turn (the caller also disables the triggering
   * button).
   */
  revertToMessage: (message: Message) => Promise<void>;
}

export const useChatStore = create<ChatState>((set, get) => {
  /**
   * Resolves once the session has no turn in the map — i.e. the main process
   * settled the previous one and `settleTurn` dropped it. Bounded, so a lost
   * `settled` can never wedge the composer: after the bound the stale turn is
   * dropped here.
   */
  const settledTurnCleared = (sessionId: string): Promise<void> => {
    const stuck = get().turns.get(sessionId);
    if (!stuck || isTurnActive(stuck)) return Promise.resolve();
    return new Promise((resolve) => {
      let unsubscribe = (): void => {};
      const finish = (): void => {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      };
      const timer = setTimeout(() => {
        if (get().turns.get(sessionId)?.turnId === stuck.turnId) putTurn(sessionId, null);
        finish();
      }, SETTLE_WAIT_MS);
      unsubscribe = useChatStore.subscribe((state) => {
        if (!state.turns.has(sessionId)) finish();
      });
      if (!get().turns.has(sessionId)) finish();
    });
  };

  /** Replaces one session's turn; `null` removes it. */
  const putTurn = (sessionId: string, turn: TurnState | null): void => {
    set((state) => {
      const turns = new Map(state.turns);
      if (turn) turns.set(sessionId, turn);
      else turns.delete(sessionId);
      return { turns };
    });
  };

  /**
   * Turns whose stream request actually reached the main process. Only those
   * will ever receive a `settled` event; a turn stopped while still preparing
   * its context never did, and is settled locally by `abortSession`.
   */
  const dispatchedTurnIds = new Set<string>();

  /** Everything `settleTurn` is allowed to touch in this store. */
  const settleContext = {
    clearTurn: (sessionId: string) => putTurn(sessionId, null),
    // Primes the session's `messages` query cache BEFORE the settled turn
    // is dropped — so the persisted assistant row is what the list renders
    // the moment the live bubble is removed (no empty flash).
    primeMessages: async (sessionId: string) => {
      try {
        // staleTime: 0 overrides the app's Infinity default: this read must
        // ALWAYS hit the backend — it exists to put the row(s) just written
        // into the cache before the live bubble is removed, and a fresh (but
        // stale-by-then) cache entry would defeat that.
        await queryClient.fetchQuery({
          queryKey: messagesQueryKey(sessionId),
          queryFn: () => eventsChannel().getMessages(sessionId),
          staleTime: 0,
        });
      } catch (e) {
        console.error('Failed to load messages:', e);
      }
    },
    setPendingResponse: (sessionId: string, entry: PendingResponseEntry) =>
      set((state) => ({ pendingResponses: new Map(state.pendingResponses).set(sessionId, entry) })),
  };

  /**
   * Opens a turn and dispatches it to the main process: the shared tail of
   * `sendMessage` (which first persists the user row) and `retryLastTurn`
   * (which persists nothing). `userId` names the row whose content is
   * replaced by `content`/`attachments` when the history is rebuilt — pass ''
   * to rebuild every row as stored. `modelSuffix` is appended to the last
   * user message for the model only and never persisted.
   */
  const loadSendContext = async () => {
    // The main process owns the settings — read them fresh at send time.
    const settings = await fetchSettings();
    // The model list for the context-window lookup — the main process's
    // CACHED connection state (a cheap read), never a fresh probe: a send
    // must not pay the /models round trip.
    const connectionState = await eventsChannel().getConnectionState().catch(() => null);
    return { settings, models: connectionState?.models ?? [] };
  };

  const startTurn = async ({
    sendContext,
    sessionId,
    userId,
    content,
    attachments,
    paired,
    reasoningEnabled,
    modelSuffix,
  }: {
    sendContext: Awaited<ReturnType<typeof loadSendContext>>;
    sessionId: string;
    userId: string;
    content: string;
    attachments?: FileData[];
    paired: PairedAttachment[];
    reasoningEnabled?: boolean;
    modelSuffix?: string;
  }): Promise<void> => {
    const { settings, models } = sendContext;

    // (4) Open the turn. From here the answer bubble is on screen.
    const turnId = crypto.randomUUID();
    putTurn(sessionId, createTurn(sessionId, turnId, paired.length > 0 ? 'preparing' : 'pending'));

    // (5) Build the context window from DB history. Prior turns' attachments
    // are resent as multimodal content parts (the model is stateless).
    // The fallback for a failed DB read is the last successful read — the
    // query cache IS the renderer's copy of the list now.
    const { history, preparedTools } = await buildTurnContext({
      sessionId,
      userId,
      content,
      attachments,
      paired,
      exposeLocalPaths: settings?.exposeAttachmentPaths ?? true,
      fallbackMessages: queryClient.getQueryData<Message[]>(messagesQueryKey(sessionId)) ?? [],
      onPreparingChange: (preparing) => {
        const turn = get().turns.get(sessionId);
        if (turn?.turnId === turnId) putTurn(sessionId, { ...turn, status: preparing ? 'preparing' : 'pending' });
      },
    });

    // The user may have stopped or deleted the session while preparing.
    const openTurn = get().turns.get(sessionId);
    if (openTurn?.turnId !== turnId) return;
    putTurn(sessionId, withPreparedTools(openTurn, preparedTools));

    const modelHistory = modelSuffix ? appendToLastUserMessage(history, modelSuffix) : history;
    const { window: contextWindow } = buildContextWindow(
      settings?.systemPrompt ?? '',
      modelHistory,
      settings?.contextTokens ??
        models.find((m) => m.id === settings?.selectedModel || m.name === settings?.selectedModel)
          ?.maxContextTokens,
      settings?.maxTokens ?? 0,
    );

    // Connection/generation settings are main-process-owned — the stream
    // call carries only the turn identity, the pre-built context window,
    // the per-turn reasoning override, and the tool calls that already ran
    // while preparing attachments (the main process persists them with the
    // answer). From here the main process owns the turn's outcome.
    dispatchedTurnIds.add(turnId);
    eventsChannel().streamMessage(
      sessionId,
      turnId,
      contextWindow,
      reasoningEnabled,
      preparedTools.length > 0 ? preparedTools : undefined,
    );
  };

  return {
    turns: new Map(),
    pendingResponses: new Map(),
    pendingFiles: [],
    composerDraft: null,

    /**
     * Starts a turn and returns. Fire-and-forget by design: the turn settles
     * through `applyStreamEvent` → `settleTurn`, so nothing here has to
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

      // A turn that was Stopped (or just finished) is still waiting for the
      // main process to persist its outcome. Writing the next user row before
      // that lands would put the partial answer + stop marker AFTER it in
      // history — so wait for the previous turn to be fully settled.
      await settledTurnCleared(activeSessionId);

      const sendContext = await loadSendContext();

      // (2) Persist the user message BEFORE streaming — the session must never
      // end with a bare user question even if the process dies mid-generation.
      // The row appears in the list when the main process's `messages`
      // broadcast (sent right after this write commits) refetches it — there
      // is no optimistic local append.
      const userId = crypto.randomUUID();
      await eventsChannel().addMessage({ id: userId, sessionId: activeSessionId, role: 'user', content: trimmed });

      // (2b) Persist attachments on the user message; their chips appear on
      // the same broadcast-driven refetch (getMessages re-reads the
      // attachment metadata with the message rows).
      const paired = await persistAttachments(userId, attachments);

      // (3) The session may have been deleted while persisting — bail. A
      // fresh read (not the (possibly stale) list cache): the session list is
      // backend-owned and this is non-React code, so confirm via IPC.
      const stillThere = await eventsChannel().getSession(activeSessionId).catch(() => null);
      if (!stillThere) return;

      await startTurn({
        sendContext,
        sessionId: activeSessionId,
        userId,
        content: trimmed,
        attachments,
        paired,
        reasoningEnabled,
      });
    },

    retryLastTurn: async (reasoningEnabled) => {
      const sessionId = useSessionStore.getState().activeSessionId;
      if (!sessionId || get().turns.has(sessionId)) return;
      // Fresh from SQLite — the markers and the partial row's tool results are
      // only authoritative there.
      const rows = await eventsChannel().getMessages(sessionId).catch(() => null);
      const retryable = rows ? findRetryableTurn(rows) : null;
      if (!retryable) return;
      try {
        await eventsChannel().deleteMessagesFrom(sessionId, retryable.deleteFromId);
      } catch (e) {
        console.error('Failed to retry:', e);
        useUiStore.getState().showToast({ severity: 'error', message: 'Failed to retry' });
        return;
      }
      // '' matches no row, so every row (the user's attachments included) is
      // rebuilt exactly as stored.
      await startTurn({
        sendContext: await loadSendContext(),
        sessionId,
        userId: '',
        content: '',
        paired: [],
        reasoningEnabled,
        modelSuffix: buildRetrySuffix(retryable.partial),
      });
    },

    /**
     * The whole stream state machine: look the turn up and reduce it. A turn
     * is settled by the main process's `settled` event — sent after it has
     * persisted the outcome — never by `done`/`error` alone. Events for a
     * session with no open turn, or from a superseded turn, are dropped —
     * that is what makes concurrent generations in different sessions safe
     * without per-send filtering.
     */
    applyStreamEvent: (envelope) => {
      const { event } = envelope;
      // Post-turn classification can land after the turn is gone, so it is
      // handled before the open-turn lookup.
      if (event.type === 'session-categorized') {
        expandCategoryIfCollapsed(event.categoryId);
        return;
      }

      const turn = get().turns.get(envelope.sessionId);
      if (!turn || turn.turnId !== envelope.turnId) return;

      // A Stopped turn is frozen until the main process settles it: text
      // already in the IPC pipe (or the rAF buffer) must not flip it back to
      // 'streaming' — that would re-activate the Stop button and lock the
      // composer until `settled`. `settled` carries the authoritative outcome,
      // so even a late `done`/`error` can be ignored.
      if (turn.status === 'aborted' && event.type !== 'settled') return;

      if (event.type === 'settled') {
        dispatchedTurnIds.delete(turn.turnId);
        // `done`/`error` already moved the status; an abort (Stop, quit,
        // supersede) leaves none — `settled` is the authoritative outcome.
        const settled: TurnState = turn.status === event.status ? turn : { ...turn, status: event.status };
        if (settled !== turn) putTurn(envelope.sessionId, settled);
        void settleTurn(settled, settleContext);
        return;
      }

      const next = reduceTurn(turn, envelope);
      if (next !== turn) putTurn(envelope.sessionId, next);
    },

    /**
     * Aborts a SPECIFIC session's turn. No-op for sessions with nothing in
     * flight; other sessions are unaffected. The main process persists the
     * partial answer + stop marker and answers with `settled`, which is what
     * drops the bubble; a turn that never reached the main process (stopped
     * while still preparing its context) is settled here.
     */
    abortSession: (sessionId: string) => {
      const turn = get().turns.get(sessionId);
      if (!isTurnActive(turn) || !turn) return;

      eventsChannel().abortStream(sessionId);

      if (dispatchedTurnIds.has(turn.turnId)) {
        putTurn(sessionId, { ...turn, status: 'aborted' });
        return;
      }
      putTurn(sessionId, null);
      void (async () => {
        if ((await eventsChannel().getSession(sessionId).catch(() => null)) === null) return;
        await eventsChannel()
          .addMessage({ id: crypto.randomUUID(), sessionId, role: 'system', content: STOPPED_MARKER })
          .catch((e) => console.error('Failed to persist turn marker:', e));
      })();
    },

    // Stop the active session's generation (stop-button context), or an
    // explicitly given session.
    stopGeneration: (sessionId?: string) => {
      const activeId = useSessionStore.getState().activeSessionId;
      const targetId = sessionId ?? (activeId && get().turns.has(activeId) ? activeId : null);
      if (!targetId) return;
      get().abortSession(targetId);
    },

    addPendingFiles: (files: File[]) => set((state) => ({ pendingFiles: [...state.pendingFiles, ...files] })),

    removePendingFile: (index: number) =>
      set((state) => ({ pendingFiles: state.pendingFiles.filter((_, i) => i !== index) })),

    clearPendingFiles: () => set({ pendingFiles: [] }),

    revertToMessage: async (message: Message) => {
      // Any turn (even a stopped one still waiting for `settled`) means rows
      // are still being written to this session.
      if (get().turns.has(message.sessionId)) return;
      try {
        // Deleting the rows cascades to the attachment blobs, so read the
        // bytes first. A failed read aborts before anything is deleted.
        const restored: File[] = [];
        for (const att of message.attachments ?? []) {
          const blob = await eventsChannel().getFile(att.id);
          if (!blob) throw new Error(`Attachment ${att.id} not found`);
          restored.push(new File([blob.data as BlobPart], att.filename, { type: att.mimeType }));
        }
        await eventsChannel().deleteMessagesFrom(message.sessionId, message.id);
        // The deleted rows leave the displayed list via the main process's
        // `messages` broadcast (the root bridge refetches) — no local slice.
        set((state) => ({
          composerDraft: { text: message.content, id: (state.composerDraft?.id ?? 0) + 1 },
          // Replace, like the draft text: appending would stack the files of
          // every consecutive revert.
          pendingFiles: restored,
        }));
      } catch (e) {
        console.error('Failed to revert:', e);
        useUiStore.getState().showToast({ severity: 'error', message: 'Failed to revert' });
      }
    },
  };
});
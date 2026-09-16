import { create } from 'zustand';
import type {
  ArtifactEvent,
  Message,
  BackgroundGenerationToast,
  GeneratingSessionEntry,
  PendingResponseEntry,
  ChatMessage,
  FileData,
  AttachmentMeta,
  ApiType,
  ToolCallEvent,
  ToolCallState,
} from '../types';
import { DEFAULT_MODEL } from '@lrdchat/constants';
import * as db from '../db/client';
import { useSessionStore } from './sessionStore';
import { useSettingsStore } from './settingsStore';
import { isNewChatName } from '../utils/naming';
import { buildContextWindow } from '../utils/messageWindow';
import {
  buildContentParts,
  buildStoredContentParts,
  type PreparedAttachment,
} from '../utils/contentParts';

/** Pending-response and toast entries auto-resolve after this TTL. */
const INDICATOR_TTL_MS = 5 * 60 * 1000;

interface IndicatorStateSlice {
  pendingResponses: Map<string, PendingResponseEntry>;
  backgroundGenerationToast: BackgroundGenerationToast | null;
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

  const toast = state.backgroundGenerationToast;
  if (toast && now - toast.createdAt >= INDICATOR_TTL_MS) {
    updates.backgroundGenerationToast = null;
  }

  return updates;
};

interface ChatState {
  // ── Display state (active session only) ──
  messages: Message[];
  isLoading: boolean;
  isThinking: boolean;
  /** True while `files:prepare` runs (MCP extraction can take seconds). */
  isPreparing: boolean;
  streamingText: string;

  // ── Model loading (global — LM Studio loads one model at a time) ──

  // ── Generation lifecycle (per session) — single source of truth ──
  generatingSessions: Map<string, GeneratingSessionEntry>;

  // ── Background responses (per session) ──
  pendingResponses: Map<string, PendingResponseEntry>;
  backgroundGenerationToast: BackgroundGenerationToast | null;

  // ── Tool usage (transient — in-memory only, cleared on generation end) ──
  toolCalls: ToolCallState[];
  /** Files an MCP tool produced during the current response. */
  artifacts: ArtifactEvent[];
  /**
   * Files staged in the composer but not yet sent. Held here rather than in
   * ChatInput so a produced artifact can be added to the next message
   * without sending one on the user's behalf.
   */
  pendingFiles: File[];
  addPendingFiles: (files: File[]) => void;
  removePendingFile: (index: number) => void;
  clearPendingFiles: () => void;

  // ── Actions ──
  loadMessages: (sessionId: string) => Promise<void>;
  addMessage: (message: Omit<Message, 'createdAt'>) => Promise<Message>;
  sendMessage: (content: string, attachments?: FileData[]) => Promise<Message | undefined>;
  setStreamingText: (text: string) => void;
  setIsLoading: (loading: boolean) => void;
  setIsThinking: (thinking: boolean) => void;
  clearChat: () => void;
  stopGeneration: (sessionId?: string) => void;
  abortSession: (sessionId: string) => void;
  setBackgroundGenerationToast: (toast: BackgroundGenerationToast | null) => void;
  handleToolCall: (event: ToolCallEvent) => void;
  clearToolCalls: () => void;

  // ── Stream helpers (per-session event routing) ──
  handleStreamChunk: (params: {
    sessionId: string;
    chunk: string;
    chunks: string[];
    activeSessionId: string;
  }) => void;
  handleStreamDone: (params: {
    sessionId: string;
    content: string;
    activeSessionId: string;
    chunks: string[];
    model?: string;
  }) => void;
  handleStreamError: (params: {
    sessionId: string;
    error: string;
    activeSessionId: string;
  }) => void;
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  isLoading: false,
  isThinking: false,
  isPreparing: false,
  streamingText: '',
  generatingSessions: new Map(),
  pendingResponses: new Map(),
  backgroundGenerationToast: null,
  toolCalls: [],
  artifacts: [],
  pendingFiles: [],

  loadMessages: async (sessionId: string) => {
    try {
      const messages = await db.getMessages(sessionId);
      // Guard: discard the result if the user switched sessions while this
      // IPC call was in flight — a stale load would overwrite the newly
      // switched session's messages.
      if (useSessionStore.getState().activeSessionId !== sessionId) return;
      set({ messages });
    } catch (e) {
      console.error('Failed to load messages:', e);
    }
  },

  // User messages only — assistant/system messages are persisted directly
  // via db.addMessage by the generation lifecycle (see the persistence
  // matrix in design §2.4).
  addMessage: async (message) => {
    const msg = await db.addMessage(message);
    set((state) => ({ messages: [...state.messages, msg] }));
    return msg;
  },

  sendMessage: async (content, attachments) => {
    const sessionStore = useSessionStore.getState();
    let activeSessionId = sessionStore.activeSessionId;

    // (1) Deferred session creation — keeps the exact name 'New Chat'
    // (orphan detection in loadSessions depends on it).
    if (!activeSessionId) {
      const pendingSessionId = sessionStore.pendingSessionId;
      if (pendingSessionId) {
        activeSessionId = pendingSessionId;
      } else {
        const session = await sessionStore.createSession('New Chat', '', '');
        sessionStore.setPendingSessionId(session.id);
        sessionStore.switchSession(session.id);
        activeSessionId = session.id;
      }
    }

    if ((!content.trim() && !attachments?.length) || !activeSessionId) return;

    const settings = useSettingsStore.getState();
    const electron = window.electron;
    if (!electron) {
      throw new Error('Electron API not available. Run with: pnpm dev (runs both GUI + Electron)');
    }

    // (2) Persist the user message BEFORE streaming — the session must never
    // end with a bare user question even if the process dies mid-generation.
    const userId = crypto.randomUUID();
    await get().addMessage({
      id: userId,
      sessionId: activeSessionId,
      role: 'user',
      content: content.trim(),
    });

    // (2b) Persist attachments on the user message; keep the metadata on the
    // in-memory message so the bubble can render chips immediately.
    // Each file is paired with its row explicitly rather than zipping two
    // arrays by index: a failed persist would otherwise shift the pairing and
    // mis-attribute extracted text to the wrong attachment.
    const paired: Array<{ file: FileData; meta: AttachmentMeta | null }> = [];
    if (attachments && attachments.length > 0) {
      for (const file of attachments) {
        try {
          paired.push({ file, meta: await db.addAttachment(userId, file) });
        } catch (e) {
          console.error('Failed to persist attachment:', e);
          paired.push({ file, meta: null });
        }
      }
      const attached = paired.map((p) => p.meta).filter((m): m is AttachmentMeta => m !== null);
      if (attached.length > 0) {
        set((state) => ({
          messages: state.messages.map((m) => (m.id === userId ? { ...m, attachments: attached } : m)),
        }));
      }
    }
    const attachmentIds = paired.map((p) => p.meta?.id ?? null);

    // (3) Reset display state for this request (incl. stale tool chips).
    set({ streamingText: '', isThinking: false, isLoading: true, toolCalls: [], artifacts: [] });

    const assistantId = crypto.randomUUID();
    const chunks: string[] = [];
    // `model` from THIS request's stream-done event — captured in the
    // listener so the post-path persist records the per-request model the
    // backend actually served.
    let responseModel: string | undefined;

    // (4) The session may have been deleted while preparing — bail.
    if (!useSessionStore.getState().sessions.some((s) => s.id === activeSessionId)) {
      set({ isLoading: false });
      return;
    }

    // (5) Register the per-session generation entry — single source of truth.
    const abortController = new AbortController();
    set((state) => ({
      generatingSessions: new Map(state.generatingSessions).set(activeSessionId, {
        abortController,
        startedAt: Date.now(),
      }),
    }));

    // (6) Event-driven completion — tagged resolution ('done' | 'error');
    // the settlement handlers below already did their part before resolving.
    let resolveCompletion!: (outcome: 'done' | 'error') => void;
    const completionPromise = new Promise<'done' | 'error'>((resolve) => {
      resolveCompletion = resolve;
    });

    // (7) Event listeners — each reads a FRESH activeSessionId at event time.
    // Each listener is filtered to THIS request's session (targetSessionId).
    // The stream channels are shared, so without this filter a single event
    // would invoke every in-flight request's listener and double-fire under
    // concurrency (I2 per-session isolation, US2).
    const targetSessionId = activeSessionId;

    const removeChunk = electron.onStreamChunk((data) => {
      if (data.sessionId !== targetSessionId) return;
      get().handleStreamChunk({
        sessionId: data.sessionId,
        chunk: data.chunk,
        chunks,
        activeSessionId: useSessionStore.getState().activeSessionId || '',
      });
    });

    const removeDone = electron.onStreamDone((data) => {
      if (data.sessionId !== targetSessionId) return;
      responseModel = data.model;
      get().handleStreamDone({
        sessionId: data.sessionId,
        content: data.content,
        chunks,
        activeSessionId: useSessionStore.getState().activeSessionId || '',
        model: responseModel,
      });
      resolveCompletion('done');
    });

    const removeError = electron.onStreamError((data) => {
      if (data.sessionId !== targetSessionId) return;
      get().handleStreamError({
        sessionId: data.sessionId,
        error: data.error,
        activeSessionId: useSessionStore.getState().activeSessionId || '',
      });
      resolveCompletion('error');
    });

    const removeThinking = electron.onStreamThinking((data) => {
      if (data.sessionId !== targetSessionId) return;
      if (data.sessionId === useSessionStore.getState().activeSessionId) {
        set({ isThinking: true });
      }
    });

    const removeThinkingDone = electron.onStreamThinkingDone((data) => {
      if (data.sessionId !== targetSessionId) return;
      if (data.sessionId === useSessionStore.getState().activeSessionId) {
        set({ isThinking: false });
      }
    });

    // Tool-usage chips — transient UI state, active session only.
    const removeToolCall = electron.onStreamToolCall((data) => {
      if (data.sessionId !== targetSessionId) return;
      if (data.sessionId === useSessionStore.getState().activeSessionId) {
        get().handleToolCall(data);
      }
    });

    // Files a tool produced (e.g. docx → pdf). Kept until the next send so
    // the user can still save one after the answer finished streaming.
    const removeArtifact = electron.onStreamArtifact?.((data) => {
      if (data.sessionId !== targetSessionId) return;
      if (data.sessionId !== useSessionStore.getState().activeSessionId) return;
      set((state) =>
        state.artifacts.some((a) => a.path === data.path)
          ? state
          : { artifacts: [...state.artifacts, data] },
      );
    });

    const removeToolResult = electron.onStreamToolResult((data) => {
      if (data.sessionId !== targetSessionId) return;
      if (data.sessionId === useSessionStore.getState().activeSessionId) {
        get().handleToolCall(data);
      }
    });

    // (8) Build the context window from DB history + fire the stream request.
    // The model is stateless, so prior turns' attachments are resent as
    // multimodal content parts: images → image_url data URLs, text-like
    // files → embedded text (see utils/contentParts).
    let history: ChatMessage[];
    // What the main process could work out about each attachment: text an MCP
    // tool extracted, or where the file is. Keyed by attachment id — never by
    // position, which a failed persist would shift.
    let prepared = new Map<string, PreparedAttachment>();
    try {
      const dbMessages = await db.getMessages(activeSessionId);
      // This is the one point where both composition paths converge: every
      // attachment id in the session is in hand, current turn included, so a
      // single round-trip serves the new turn and the rebuilt history alike.
      // The current turn's ids come from the rows just written, not from the
      // re-read: they are authoritative here, and relying on getMessages to
      // round-trip them would silently skip preparation if it did not.
      const ids = [
        ...new Set([
          ...paired.map((p) => p.meta?.id).filter((id): id is string => Boolean(id)),
          ...dbMessages.flatMap((m) => (m.attachments ?? []).map((a) => a.id)),
        ]),
      ];
      if (ids.length > 0) {
        try {
          set({ isPreparing: true });
          const sourcePaths: Record<string, string> = {};
          for (const { file, meta } of paired) {
            if (meta && file.sourcePath) sourcePaths[meta.id] = file.sourcePath;
          }
          const results = await electron.prepareAttachments({
            ids,
            sourcePaths,
            exposeLocalPaths: settings.exposeAttachmentPaths ?? true,
          });
          prepared = new Map(results.map((r) => [r.id, r]));
          // Pre-processing runs before the stream opens, so it never passes
          // through the agentic loop that emits ai:stream-tool-call. Without
          // this the user sees no sign that Tika (or any other server) was
          // used on their document.
          const chips: ToolCallState[] = results
            .filter((r) => r.toolName)
            .map((r) => ({
              callId: `prepare-${r.id}`,
              toolName: r.toolName as string,
              serverName: r.serverName ?? 'MCP',
              status: r.error ? ('error' as const) : ('done' as const),
              ...(r.error ? { error: r.error } : {}),
              ...(r.extractedText ? { result: r.extractedText } : {}),
            }));
          if (chips.length > 0) set((state) => ({ toolCalls: [...chips, ...state.toolCalls] }));
        } catch (e) {
          // Degrade to the plain placeholders rather than failing the send.
          console.error('Attachment preparation failed:', e);
        } finally {
          set({ isPreparing: false });
        }
      }
      history = [];
      for (const m of dbMessages) {
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        if (m.id === userId) {
          history.push({
            role: m.role,
            content: buildContentParts(content.trim(), attachments, prepared, attachmentIds),
          });
        } else if (m.attachments && m.attachments.length > 0) {
          history.push({
            role: m.role,
            content: await buildStoredContentParts(m, (id) => db.getFile(id), prepared),
          });
        } else {
          history.push({ role: m.role, content: m.content });
        }
      }
    } catch {
      history = get().messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: m.content }));
    }
    if (history.length === 0) {
      history = [
        { role: 'user', content: buildContentParts(content.trim(), attachments, prepared, attachmentIds) },
      ];
    }
    const { window: contextWindow } = buildContextWindow(
      settings.systemPrompt,
      history,
      settings.contextTokens ??
        settings.models.find(
          (m) => m.id === settings.selectedModel || m.name === settings.selectedModel,
        )?.maxContextTokens,
      settings.maxTokens,
    );
    electron.streamMessage(
      activeSessionId,
      contextWindow,
      settings.apiEndpoint,
      settings.temperature,
      settings.maxTokens,
      settings.selectedModel,
      settings.apiKey,
      settings.apiType,
    );

    // (10) Wait for completion or abort — event-driven, no polling.
    // The AbortSignal is not a Promise, so it is wrapped in a real one.
    const abortPromise = new Promise<'aborted'>((resolve) => {
      const signal = abortController.signal;
      if (signal.aborted) resolve('aborted');
      else signal.addEventListener('abort', () => resolve('aborted'), { once: true });
    });

    let outcome: 'done' | 'error' | 'aborted';
    try {
      outcome = await Promise.race([completionPromise, abortPromise]);
    } finally {
      removeChunk();
      removeDone();
      removeError();
      removeThinking();
      removeThinkingDone();
      removeToolCall();
      removeToolResult();
      removeArtifact?.();
    }

    // Captured in the same microtask the race settled, so the persist
    // decision cannot race with a session switch.
    const stillActive = useSessionStore.getState().activeSessionId === activeSessionId;

    if (outcome === 'aborted') {
      // Persist partial content + stopped marker — only if the session still
      // exists (the delete path aborts and then removes the session).
      const sessionExists = useSessionStore.getState().sessions.some((s) => s.id === activeSessionId);
      if (sessionExists) {
        const finalContent = chunks.join('');
        if (finalContent) {
          await db.addMessage({
            id: assistantId,
            sessionId: activeSessionId,
            role: 'assistant',
            content: finalContent,
            model: settings.selectedModel || DEFAULT_MODEL,
          }).catch((e) => console.error('Failed to persist partial response:', e));
        }
        await db.addMessage({
          id: crypto.randomUUID(),
          sessionId: activeSessionId,
          role: 'system',
          content: '⏹ Generation stopped',
        }).catch((e) => console.error('Failed to persist stopped marker:', e));
      }
      if (stillActive) {
        set({ streamingText: '', isLoading: false, isThinking: false, toolCalls: [] });
        await get().loadMessages(activeSessionId);
      }
    } else if (stillActive) {
      // 'done' | 'error' — the settlement handler persisted the background
      // case; the active assistant message is persisted here (exactly one
      // write per message). Errors were already persisted as
      // [Generation failed: …] by handleStreamError.
      if (outcome === 'done') {
        await db.addMessage({
          id: assistantId,
          sessionId: activeSessionId,
          role: 'assistant',
          content: chunks.join(''),
          model: responseModel,
        }).catch((e) => console.error('Failed to persist response:', e));
      }
      set({ streamingText: '', isLoading: false, isThinking: false, toolCalls: [] });
      await get().loadMessages(activeSessionId);
    }

    if (outcome === 'done') {
      // Promote pending session + AI title — only on successful completion.
      const ss = useSessionStore.getState();
      if (ss.pendingSessionId === activeSessionId) ss.promotePendingToActive();
      const session = useSessionStore.getState().sessions.find((s) => s.id === activeSessionId);
      if (session && isNewChatName(session.name)) {
        const userMsg = content.trim();
        generateTitleWithAI(
          userMsg,
          settings.apiEndpoint,
          settings.selectedModel,
          settings.systemPrompt,
          settings.temperature,
          settings.maxTokens,
          settings.apiKey,
          settings.apiType,
        )
          .then((title) => {
            if (title && title !== 'New Chat') return ss.renameSession(activeSessionId, title);
            return generateSessionTitle(userMsg, chunks.join(''), settings.apiEndpoint, settings.selectedModel).then(
              (fallback) => {
                if (fallback && fallback !== 'New Chat') return ss.renameSession(activeSessionId, fallback);
              },
            ).catch(() => {});
          })
          .catch((e) => {
            console.error('Failed to generate AI title, falling back to heuristic:', e);
          });
      }
    }

    return {
      id: assistantId,
      sessionId: activeSessionId,
      role: 'assistant' as const,
      content: chunks.join(''),
      createdAt: Date.now(),
    };
  },

  // ===== Stream helpers (per-session event routing) =====

  // Processes incoming SSE chunks. The guard drops events for finished or
  // deleted sessions. The active session gets live display; background
  // sessions only accumulate in the caller-owned chunks array.
  handleStreamChunk: ({ sessionId, chunk, chunks, activeSessionId }) => {
    const state = get();
    if (!state.generatingSessions.has(sessionId)) return;

    chunks.push(chunk);

    if (sessionId === activeSessionId) {
      // Fresh get() per call → correct accumulation across events.
      set({ streamingText: state.streamingText + chunk });
    }
  },

  // Finalizes a stream. The entry is removed here (single removal point for
  // normal completion). The active session's assistant message is persisted
  // by sendMessage's post-path after the race settles — not here. Background
  // sessions persist directly and surface via the pending indicator + toast.
  handleStreamDone: ({ sessionId, content, activeSessionId, chunks, model }) => {
    const state = get();
    if (!state.generatingSessions.has(sessionId)) return;

    const newGenerating = new Map(state.generatingSessions);
    newGenerating.delete(sessionId);

    if (sessionId === activeSessionId) {
      // Active: state cleanup only — sendMessage's post-path persists.
      set({ generatingSessions: newGenerating });
    } else {
      // Background: direct DB write (bypasses the active session's messages
      // array) + pendingResponses entry + toast.
      const fullContent = content || chunks.join('');
      const messageId = crypto.randomUUID();
      db.addMessage({ id: messageId, sessionId, role: 'assistant', content: fullContent, model }).catch((e) => {
        console.error('Failed to persist background response:', e);
      });

      const newPending = new Map(state.pendingResponses);
      newPending.set(sessionId, { chunks: [...chunks], messageId, createdAt: Date.now() });

      const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
      set({
        generatingSessions: newGenerating,
        pendingResponses: newPending,
        backgroundGenerationToast: {
          open: true,
          sessionId,
          sessionName: session?.name || 'Unknown',
          isError: false,
          content: fullContent,
          createdAt: Date.now(),
        },
      });
    }
  },

  // Handles stream errors for both active and background sessions. Persists
  // [Generation failed: …] in both cases so the session never ends with a
  // bare user question; background sessions additionally raise an error toast.
  handleStreamError: ({ sessionId, error, activeSessionId }) => {
    const state = get();
    if (!state.generatingSessions.has(sessionId)) return;

    // Backend may have gone away mid-session — re-check connectivity
    // (fire-and-forget; only mutates settingsStore, never chatStore).
    useSettingsStore.getState().checkBackendConnection().catch(() => {});

    const newGenerating = new Map(state.generatingSessions);
    newGenerating.delete(sessionId);

    db.addMessage({
      id: crypto.randomUUID(),
      sessionId,
      role: 'assistant',
      content: `[Generation failed: ${error}]`,
    }).catch((e) => console.error('Failed to persist stream error:', e));

    if (sessionId === activeSessionId) {
      // Post-path will loadMessages to show the error line.
      set({
        generatingSessions: newGenerating,
        isLoading: false,
        streamingText: '',
        isThinking: false,
      });
    } else {
      const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId);
      set({
        generatingSessions: newGenerating,
        backgroundGenerationToast: {
          open: true,
          sessionId,
          sessionName: session?.name || 'Unknown',
          isError: true,
          content: error,
          createdAt: Date.now(),
        },
      });
    }
  },

  // Aborts a SPECIFIC session's stream (IPC + local controller) and removes
  // its generation entry. No-op for non-generating sessions. Other
  // sessions' streams are unaffected.
  abortSession: (sessionId: string) => {
    const state = get();
    const entry = state.generatingSessions.get(sessionId);
    if (!entry) return;

    const electron = window.electron;
    if (electron) {
      electron.abortStream(sessionId);
    } else {
      console.warn('Electron API not available — cannot abort stream');
    }

    // Resolves the in-flight race in sendMessage via the abortPromise.
    entry.abortController.abort();

    const newGenerating = new Map(state.generatingSessions);
    newGenerating.delete(sessionId);
    set({ generatingSessions: newGenerating });
  },

  // Stop the active session's generation (stop-button context), or an
  // explicitly given session. Resolves the target and delegates to abortSession.
  stopGeneration: (sessionId?: string) => {
    const state = get();
    const activeId = useSessionStore.getState().activeSessionId;
    const targetId = sessionId ?? (activeId && state.generatingSessions.has(activeId) ? activeId : null);
    if (!targetId) return;
    get().abortSession(targetId);
  },

  // Display state ONLY — never generation state. Sole call site: the Sidebar
  // delete flow when the deleted session was active. Other sessions'
  // in-flight generations are untouched by construction.
  clearChat: () => {
    set({ messages: [], streamingText: '', isThinking: false, isLoading: false });
  },

  setStreamingText: (streamingText: string) => {
    set({ streamingText });
  },

  setIsLoading: (isLoading: boolean) => {
    set({ isLoading });
  },

  setIsThinking: (isThinking: boolean) => {
    set({ isThinking });
  },

  setBackgroundGenerationToast: (toast: BackgroundGenerationToast | null) => {
    set({ backgroundGenerationToast: toast });
  },

  // Applies a tool-call event: inserts a new chip (starting) or updates the
  // existing chip with matching callId (running → done/error, carrying the
  // result preview or error message).
  handleToolCall: (event: ToolCallEvent) => {
    set((state) => {
      const existing = state.toolCalls.find((tc) => tc.callId === event.callId);
      const entry: ToolCallState = {
        callId: event.callId,
        toolName: event.toolName,
        serverName: event.serverName,
        status: event.status,
        ...(event.result !== undefined ? { result: event.result } : {}),
        ...(event.error !== undefined ? { error: event.error } : {}),
      };
      return {
        toolCalls: existing
          ? state.toolCalls.map((tc) => (tc.callId === event.callId ? { ...tc, ...entry } : tc))
          : [...state.toolCalls, entry],
      };
    });
  },

  addPendingFiles: (files: File[]) => set((state) => ({ pendingFiles: [...state.pendingFiles, ...files] })),

  removePendingFile: (index: number) =>
    set((state) => ({ pendingFiles: state.pendingFiles.filter((_, i) => i !== index) })),

  clearPendingFiles: () => set({ pendingFiles: [] }),

  clearToolCalls: () => {
    set({ toolCalls: [] });
  },
}));

// AI-powered title generation
export async function generateTitleWithAI(
  userMessage: string,
  apiEndpoint: string,
  model: string,
  systemPrompt?: string,
  temperature?: number,
  maxTokens?: number,
  apiKey?: string,
  apiType?: ApiType,
): Promise<string | null> {
  try {
    const electron = window.electron;
    if (!electron) return null;

    const title = await electron.generateTitle({
      userMessage,
      apiEndpoint,
      model,
      systemPrompt,
      temperature: temperature ?? 0.3,
      maxTokens: maxTokens ?? 30,
      apiKey,
      apiType,
    });

    return title && title.length >= 2 ? title : null;
  } catch {
    return null;
  }
}

// Generate a short session title from the first user message and AI response
// Hybrid approach: heuristic fast path + AI response word enrichment
export async function generateSessionTitle(
  userMessage: string,
  aiResponse: string,
  _apiEndpoint: string,
  _model: string,
): Promise<string> {
  try {
    // Strategy 1: Heuristic fast path — extract key topic from user message
    const trimmedUser = userMessage.trim();
    let title = '';

    const questionPattern = /^(what|how|why|when|where|who|can|should|is|are|do|does)\b/i;
    const imperativePattern = /^(write|create|explain|summarize|translate|convert|fix|debug|list|generate|describe|compare)/i;

    if (questionPattern.test(trimmedUser)) {
      // For questions: extract key terms after the question word
      const words = trimmedUser.split(/\s+/).slice(0, 5).join(' ');
      title = words.replace(/[?].*$/, '').trim();
    } else if (imperativePattern.test(trimmedUser)) {
      // For commands: extract the action + key object
      const words = trimmedUser.split(/\s+/).slice(0, 6).join(' ');
      title = words.replace(/[:;,.].*$/, '').trim();
    } else {
      // General: take first meaningful phrase (up to first punctuation or 6 words)
      const match = trimmedUser.match(/^(\S+(?:\s+\S+){0,5})(?:[.?!,;]|$)/);
      title = match ? match[1].trim() : trimmedUser.slice(0, 40);
    }

    // Strategy 2: If title is too short or generic, use AI response word enrichment
    if (title.length < 4 || isTooShortOrGeneric(title)) {
      // Try heuristic enrichment from AI response context first
      const aiWords = aiResponse.split(/\s+/).filter((w) => w.length > 3).slice(0, 3);
      if (aiWords.length > 0) {
        title = title ? `${title} (${aiWords.slice(0, 2).join(' ')})` : aiWords.join(' ');
      }

      // If still generic after enrichment, fall back to "New Chat"
      if (title.length < 4 || isTooShortOrGeneric(title)) {
        title = 'New Chat';
      }
    }

    // Truncate to reasonable length
    if (title.length > 45) {
      title = title.slice(0, 42) + '...';
    }

    // Final fallback
    if (!title || title.length < 2) {
      title = 'New Chat';
    }

    return title;
  } catch {
    return 'New Chat';
  }
}

export function isTooShortOrGeneric(title: string): boolean {
  const generic = ['new chat', 'chat', 'conversation', 'help', 'hello', 'hi', 'hey'];
  return generic.includes(title.toLowerCase().trim());
}

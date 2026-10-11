import { ipcMain, BrowserWindow } from 'electron';
import type { ProgressInfo } from '@huggingface/transformers';
import type { IpcSendMap } from '@lrd-chat/shared/ipc';
import { STREAM_EVENT_CHANNEL, type StreamEnvelope } from '@lrd-chat/shared/stream';
import { CENTROID_REBUILD_STATUS_CHANNEL, EMBED_DOWNLOAD_PROGRESS_CHANNEL } from '@lrd-chat/shared/constants';

import { MESSAGE_EVENTS, MESSAGE_FILE_EVENTS, MESSAGE_SESSION_EVENTS } from '../messages/messages.js';
import { FILE_EVENTS } from '../files/files.js';
import { SESSION_EVENTS, SESSION_AI_EVENTS } from '../sessions/sessions.js';
import { MCP_EVENTS } from '../mcp/mcp.js';
import { SETTINGS_EVENTS } from '../settings/settings.js';
import { CATEGORY_EVENTS } from '../categories/categories.js';
import { CLASSIFICATION_CATEGORY_EVENTS, centroidRebuildScheduler } from '../classification/classification.js';
import { EMBEDDINGS_EVENTS, requestDownload } from '../embeddings/embeddings.js';
import { AI_EVENTS, runStreamTurn, abortTurn } from '../ai/ai.js';
import { LOG_EVENTS, createLogger } from '../logging/logging.js';

/** The F3.6 module logger — the `ai:stream` handler's backstop logs through it. */
const log = createLogger('ipc');

/**
 * One channel's name paired with the module function that implements it.
 * `handler` is deliberately untyped beyond `never[] -> unknown` — each event
 * comes from a different module function with its own real signature, and
 * that signature is already enforced where the function is defined.
 * `never[]` (not `any[]`) keeps both directions type-safe: any module
 * handler, whatever its real parameter types, is assignable here, and the
 * `ipcMain.handle` rest args still flow through at the call site.
 */
export interface IpcEvent {
  channel: string;
  handler: (...args: never[]) => unknown;
  /** Module-owned phrase for `Failed to <errorContext>: …` — see `wrapIpc`. */
  errorContext?: string;
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Wraps one handler with the IPC failure contract: the ORIGINAL error (stack
 * and all) is logged in main — Electron only ships `.message` to the renderer
 * — and, when the module declared an `errorContext`, rethrown as
 * `Failed to <errorContext>: <message>` (the text the renderer displays;
 * owned by the module, applied here). Without a context the error passes
 * through untouched. Always async, so a sync throw becomes a rejection like
 * the one `ipcMain.handle` would produce anyway.
 */
export const wrapIpc = (
  channel: string,
  errorContext: string | undefined,
  handler: (...args: never[]) => unknown,
): ((...args: unknown[]) => Promise<unknown>) => {
  return async (...args: unknown[]): Promise<unknown> => {
    try {
      return await (handler as (...a: unknown[]) => unknown)(...args);
    } catch (error) {
      log.warn(`${channel} failed:`, error);
      if (!errorContext) throw error;
      throw Object.assign(new Error(`Failed to ${errorContext}: ${errorMessage(error)}`), { cause: error });
    }
  };
};

/**
 * Fail-closed sender-frame check: the event's `senderFrame` must be the
 * `WebContents`' own `mainFrame`. A child frame (e.g. an `<iframe>` rendering
 * model output with `dangerouslySetInnerHTML`) has a different `senderFrame`
 * and is rejected. Missing frame info (which never happens in Electron 43
 * production, but can in test harnesses) is also rejected.
 */
const isTrustedSenderFrame = (event: unknown): boolean => {
  const e = event as { sender?: { mainFrame?: unknown }; senderFrame?: unknown } | null | undefined;
  return Boolean(e?.sender && e?.senderFrame && e.senderFrame === e.sender.mainFrame);
};

/**
 * Validates the `ai:stream` payload before handing it to `runStreamTurn`.
 * Returns an error message if the shape is wrong, `null` if valid.
 */
const validateStreamParams = (params: unknown): string | null => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return 'Stream params must be an object';
  }
  const p = params as Record<string, unknown>;
  if (typeof p.sessionId !== 'string' || p.sessionId.length === 0) {
    return 'sessionId must be a non-empty string';
  }
  if (typeof p.turnId !== 'string' || p.turnId.length === 0) {
    return 'turnId must be a non-empty string';
  }
  if (!Array.isArray(p.messages)) {
    return 'messages must be an array';
  }
  for (const msg of p.messages as unknown[]) {
    if (typeof msg !== 'object' || msg === null) {
      return 'each message must be an object';
    }
    const role = (msg as Record<string, unknown>).role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant') {
      return "message role must be 'system', 'user', or 'assistant'";
    }
  }
  if (p.reasoningEnabled !== undefined && typeof p.reasoningEnabled !== 'boolean') {
    return 'reasoningEnabled must be a boolean';
  }
  return null;
};

/**
 * Wires every `{ channel, handler }` pair to `ipcMain.handle` — the one
 * mechanical loop every business module's `*_EVENTS` array goes through.
 * Failures go through `wrapIpc`: logged with the original stack, and — when
 * the module's entry declares an `errorContext` — rethrown as the
 * user-facing `Failed to <context>: <message>` the module owns.
 *
 * Every request is gated by a fail-closed sender-frame check
 * (`isTrustedSenderFrame`): a child frame (e.g. an `<iframe>` rendering
 * untrusted content) cannot invoke any channel registered through this loop.
 */
export const registerEvents = (events: readonly IpcEvent[]): void => {
  for (const { channel, handler, errorContext } of events) {
    const wrapped = wrapIpc(channel, errorContext, handler);
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSenderFrame(event)) {
        throw new Error(`IPC request from untrusted sender frame (channel: ${channel})`);
      }
      // `args` is `any[]` per Electron's `ipcMain.handle` typing — the
      // `never[]` handler is cast inside `wrapIpc`; each handler's real
      // signature is enforced by `defineEvents` against `IpcInvokeMap`.
      return wrapped(...args);
    });
  }
};

/**
 * Everything below is private — `main.ts` only ever calls `registerAllHandlers`. Split into one
 * function per concern purely for readability; none of these are meant to be called individually
 * or reused elsewhere. Handlers are added/removed in the business modules' own `*_EVENTS` arrays,
 * not here — this file should rarely need to change.
 */

/**
 * Broadcasts `CentroidRebuildScheduler`'s pending count to every open window whenever it
 * changes — the scheduler itself stays Electron-free (see its `onStatusChange` doc comment); this
 * is the one place that bridges it to a renderer push channel, the same shape as
 * `EMBED_DOWNLOAD_PROGRESS_CHANNEL`. A background rebuild is never triggered BY a live,
 * still-open IPC call (it fires on its own debounce, long after `classifySession`/`classifyAll`
 * already returned), so there's no single `event.sender` to reply to — every window gets it.
 */
function wireCentroidRebuildBroadcast(): void {
  centroidRebuildScheduler.onStatusChange((pendingCount) => {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(CENTROID_REBUILD_STATUS_CHANNEL, { pendingCount });
    }
  });
}

function registerCategoryHandlers(): void {
  wireCentroidRebuildBroadcast(); // the one piece of real IPC-specific plumbing this group owns
  registerEvents([...CATEGORY_EVENTS, ...CLASSIFICATION_CATEGORY_EVENTS]);
}

function registerEmbeddingsHandlers(): void {
  registerEvents(EMBEDDINGS_EVENTS);

  /**
   * Explicit, user-triggered download (the user's own correction: no silent
   * auto-download on first classification attempt). Loading the pipeline
   * IS the download — the worker caches the result, so the very next
   * `embedTextsLocal` call for this model reuses it instead of reloading.
   * Needs `event.sender` for progress push, so it stays hand-written here
   * rather than going through the generic registry loop.
   */
  ipcMain.handle('embed:downloadModel', async (event, modelId: string): Promise<void> => {
    if (!isTrustedSenderFrame(event)) {
      throw new Error('IPC request from untrusted sender frame (channel: embed:downloadModel)');
    }
    const send = (payload: { status: string; file?: string; loaded?: number; total?: number }): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(EMBED_DOWNLOAD_PROGRESS_CHANNEL, { modelId, ...payload });
      }
    };
    await requestDownload(modelId, (info: ProgressInfo) => {
      switch (info.status) {
        case 'progress':
          send({ status: info.status, file: info.file, loaded: info.loaded, total: info.total });
          break;
        case 'initiate':
        case 'download':
        case 'done':
          send({ status: info.status, file: info.file });
          break;
        default:
          send({ status: info.status });
      }
    });
    send({ status: 'ready' });
  });
}

function registerAIHandlers(): void {
  ipcMain.on('ai:stream', async (event, params: IpcSendMap['ai:stream']['args'][0]) => {
    if (!isTrustedSenderFrame(event)) return;

    const validationError = validateStreamParams(params);
    if (validationError) {
      const p = params as Record<string, unknown> | null | undefined;
      const sessionId = typeof p?.sessionId === 'string' ? p.sessionId : '';
      const turnId = typeof p?.turnId === 'string' ? p.turnId : '';
      if (!event.sender.isDestroyed()) {
        event.sender.send(STREAM_EVENT_CHANNEL, {
          sessionId,
          turnId,
          round: 0,
          event: { type: 'error', kind: 'other', raw: validationError },
        } satisfies StreamEnvelope);
      }
      return;
    }

    try {
      await runStreamTurn(params, (envelope) => {
        // A closed/hidden window destroys the sender mid-stream. Rather than
        // keep generating into the void, abort the turn outright — the interim
        // safe choice (the decision is coupled to the streaming-model work in
        // 05; until then, abort) — and push no further events.
        if (event.sender.isDestroyed()) {
          abortTurn(envelope.sessionId);
          return;
        }
        event.sender.send(STREAM_EVENT_CHANNEL, envelope);
      });
    } catch (err) {
      // Backstop: an error that escaped `runStreamTurn`'s OWN try/catch (e.g.
      // the settings read at the top of the turn) must still settle the turn
      // with a single error event — the GUI must never sit on "Generating…".
      // `runStreamTurn` already logs and emits for the failures it catches
      // itself, so this fires only for the ones it does NOT — the two cannot
      // overlap, hence no double-emit.
      const raw = err instanceof Error ? err.message : String(err);
      log.error('AI stream handler error:', raw);
      if (!event.sender.isDestroyed()) {
        event.sender.send(STREAM_EVENT_CHANNEL, {
          sessionId: params.sessionId,
          turnId: params.turnId,
          round: 0,
          event: { type: 'error', kind: 'other', raw },
        } satisfies StreamEnvelope);
      }
    }
  });

  // Abort stream event handler — GUI fires this when user clicks Stop.
  ipcMain.on('ai:abortStream', (event, { sessionId }: IpcSendMap['ai:abortStream']['args'][0]) => {
    if (!isTrustedSenderFrame(event)) return;
    abortTurn(sessionId);
  });

  registerEvents([...AI_EVENTS, ...SESSION_AI_EVENTS]);
}

/** Every channel whose module needs nothing beyond the generic loop above — no `event.sender`, no extra wiring. */
function registerSimpleHandlers(): void {
  registerEvents([
    ...MESSAGE_EVENTS,
    ...MESSAGE_FILE_EVENTS,
    ...MESSAGE_SESSION_EVENTS,
    ...FILE_EVENTS,
    ...SESSION_EVENTS,
    ...MCP_EVENTS,
    ...SETTINGS_EVENTS,
  ]);
}

/**
 * The renderer-error logging channel (`log:write`) — registered through the
 * generic loop so it inherits the fail-closed sender-frame check. The handler
 * lives in the logging module (`LOG_EVENTS`); it only writes a redacted line to
 * the winston logger, so no `event.sender` / extra wiring is needed here.
 */
function registerLoggingHandlers(): void {
  registerEvents(LOG_EVENTS);
}

/** The one thing `main.ts` calls to set up every IPC channel. */
export function registerAllHandlers(): void {
  registerSimpleHandlers();
  registerCategoryHandlers();
  registerEmbeddingsHandlers();
  registerAIHandlers();
  registerLoggingHandlers();
}

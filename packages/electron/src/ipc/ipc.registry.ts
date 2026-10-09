import { ipcMain, BrowserWindow } from 'electron';
import type { ProgressInfo } from '@huggingface/transformers';
import type { ChatMessage } from '../types.js';
import { STREAM_EVENT_CHANNEL } from '@lrd-chat/shared/stream';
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

/**
 * One channel's name paired with the module function that implements it.
 * `handler` is deliberately untyped beyond `unknown[] -> unknown` — each
 * event comes from a different module function with its own real signature,
 * and that signature is already enforced where the function is defined.
 */
export interface IpcEvent {
  channel: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (...args: any[]) => unknown;
}

/**
 * Wires every `{ channel, handler }` pair to `ipcMain.handle` — the one
 * mechanical loop every business module's `*_EVENTS` array goes through.
 * Error handling is NOT this loop's job: a thrown `Error`'s `.message`
 * already propagates to the renderer as a rejected promise, and each module
 * already throws a message appropriate to show the user.
 */
export const registerEvents = (events: readonly IpcEvent[]): void => {
  for (const { channel, handler } of events) {
    ipcMain.handle(channel, (_event, ...args) => handler(...args));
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
  ipcMain.on('ai:stream', async (event, params: {
    sessionId: string;
    turnId: string;
    messages: ChatMessage[];
    reasoningEnabled?: boolean;
  }) => {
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
  });

  // Abort stream event handler — GUI fires this when user clicks Stop.
  ipcMain.on('ai:abortStream', (_event, { sessionId }: { sessionId: string }) => {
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

/** The one thing `main.ts` calls to set up every IPC channel. */
export function registerAllHandlers(): void {
  registerSimpleHandlers();
  registerCategoryHandlers();
  registerEmbeddingsHandlers();
  registerAIHandlers();
}

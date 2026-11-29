import { app, utilityProcess } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import type { ProgressInfo } from '@huggingface/transformers';
import type { WorkerRequest, WorkerResponse } from './embeddings.protocol.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('embeddings');

/**
 * Private: local (on-device) embeddings backend — computes vectors via
 * `@huggingface/transformers`, no network call per classification, no
 * chat-connection dependency at all. Counterpart to `embeddings.api.ts` (the
 * API-mode backend); `embeddings.ts`'s `resolveEmbeddings` dispatches
 * between the two based on the `embeddingsProvider` setting. Only
 * `embeddings.ts` imports this file.
 *
 * The actual model load/inference (`device: 'cpu'`'s native
 * `onnxruntime-node`, NOT `'wasm'`) runs in a separate `utilityProcess`
 * (`embeddings.worker.ts`), not here — see that file's doc comment for why.
 * This file is the thin bridge: the two pure-filesystem functions
 * (`isModelDownloaded`, `deleteModel`) stay here since they don't need the
 * heavy `@huggingface/transformers` load at all; everything else forwards
 * to the worker over its message port while keeping the exact same function
 * signatures, so `embeddings.ts`'s `resolveEmbeddings` never sees the
 * difference between this and the API backend.
 *
 * Packaging note: `onnxruntime-node`'s native binary needs BOTH an
 * `asarUnpack` entry (`electron-builder.yml`) and a root `package.json`
 * dependency declaration (electron-builder's dependency walker resolves
 * against the repo root, not `packages/electron/package.json`).
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const getModelsCacheDir = (): string => path.join(app.getPath('userData'), 'models');

/**
 * Per-request liveness bound for the worker bridge. The timer measures SILENCE,
 * not total work — ANY reply for a request (a progress tick, a result, an
 * error) re-arms it — so a slow model download that keeps reporting progress,
 * or a legitimately large batch, never trips it. A worker that goes silent
 * past the bound while a request is in flight is HUNG (blocked in native code
 * without crashing/exiting) and is reaped + respawned like a crash. 120s of
 * silence is long enough for a quiet stretch of CPU inference on a slow
 * machine (batches are capped small — 25 for Autoclassify, 50 for a centroid
 * rebuild), short enough that a true hang is caught in two minutes instead of
 * leaving `classifySession`/`classifyAllSessions` pending forever.
 */
export const EMBEDDINGS_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Recognisable "the worker hung" failure — `instanceof`-able by callers that
 * need to distinguish a timeout (the worker was reaped and will be lazily
 * respawned on the next call) from any other failure. `classification.ts`
 * imports it through `embeddings.ts` to report a timed-out batch as the
 * skipped `{ checked, assigned: 0 }` result instead of throwing.
 */
export class EmbeddingsTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingsTimeoutError';
  }
}

/**
 * Cheap on-disk check — does NOT load the model. Transformers.js lays a
 * downloaded model out as `<cacheDir>/<modelId>/onnx/*.onnx` (plus
 * `config.json`/`tokenizer.json` alongside). Checks for the SPECIFIC
 * `dtype: LOCAL_EMBEDDING_DTYPE` ('q8') variant's file (`*_quantized.onnx`),
 * not just any `.onnx` file — an install that only has the full-precision
 * `model.onnx` cached (e.g. from before this file requested a `dtype`) must
 * NOT report "downloaded", or the Download button would show "Downloaded"
 * while the first real embed call silently re-downloads the quantized file
 * it actually needs.
 */
export const isModelDownloaded = (modelId: string): boolean => {
  const onnxDir = path.join(getModelsCacheDir(), modelId, 'onnx');
  if (!fs.existsSync(onnxDir)) return false;
  try {
    return fs.readdirSync(onnxDir).some((f) => f.endsWith('_quantized.onnx'));
  } catch {
    return false;
  }
};

type IdRequest = Extract<WorkerRequest, { id: number }>;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (info: ProgressInfo) => void;
  /** Re-arms this request's liveness timer — any reply proves the worker is alive. */
  renew: () => void;
}

let worker: ReturnType<typeof utilityProcess.fork> | null = null;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

/** Last bytes of the worker's stderr — the only trace of a native crash (ONNX abort message etc.). */
const STDERR_TAIL_BYTES = 2000;
let stderrTail = '';

/**
 * Requests are serialized: embedding runs on the local CPU (native ONNX), so
 * parallel batches only compete for the same cores/memory — and a burst of
 * them (e.g. a centroid rebuild for every category after a model switch) was
 * crashing the worker. At most ONE id-request is in flight at a time; the rest
 * wait here in FIFO order. `busy` is true from the moment a request starts
 * until it settles.
 */
interface QueuedRequest {
  start: () => void;
  reject: (error: Error) => void;
}
const queue: QueuedRequest[] = [];
let busy = false;

const startNext = (): void => {
  const next = queue.shift();
  if (!next) {
    busy = false;
    return;
  }
  next.start();
};

/** Rejects every in-flight request (snapshot first — `settle` may start the next queued one synchronously). */
const rejectPending = (error: Error): void => {
  const requests = [...pending.values()];
  pending.clear();
  for (const request of requests) request.reject(error);
};

/**
 * Lazily forks the embeddings worker on first use (mirrors the old lazy
 * pipeline load). `init` — the model cache dir, which a `utilityProcess`
 * can't get itself via `app.getPath` — is always the first message sent on
 * a fresh worker; Node preserves message order on a port, so every request
 * queued right after it is guaranteed to see the cache dir already set.
 */
const getWorker = (): ReturnType<typeof utilityProcess.fork> => {
  if (worker) return worker;
  const w = utilityProcess.fork(path.join(__dirname, 'embeddingsWorker.js'), [], { stdio: 'pipe' });
  stderrTail = '';
  w.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-STDERR_TAIL_BYTES);
  });
  w.on('message', (message: WorkerResponse) => handleWorkerMessage(message));
  w.on('exit', (code?: number) => handleWorkerExit(w, code));
  w.postMessage({ type: 'init', cacheDir: getModelsCacheDir() } satisfies WorkerRequest);
  worker = w;
  return w;
};

/**
 * A native crash in the worker (the whole reason it's a separate process)
 * takes only that process down — `exit` is Electron's clean signal that it
 * happened. Every in-flight request rejects with a readable error instead
 * of hanging forever; the next call lazily forks a fresh worker. The
 * stale-worker guard makes any `exit` from a worker that is no longer the
 * current one a no-op — a hung-timeout kill (or the quit-time `shutdown`)
 * can land its `exit` AFTER a fresh worker was already forked, and it must
 * never reject a request already riding that fresh worker.
 */
const handleWorkerExit = (exited: ReturnType<typeof utilityProcess.fork>, code?: number): void => {
  if (worker !== exited) return;
  worker = null;
  log.error(`Embeddings worker exited unexpectedly (exit code ${code ?? 'unknown'})`, {
    inFlight: pending.size,
    queued: queue.length,
    stderrTail: stderrTail || undefined,
  });
  rejectPending(new Error('Embeddings worker crashed — try again'));
};

/**
 * A HUNG worker — blocked in native code, never replying, never exiting — is
 * reaped exactly like a crash: hard `kill()` (the protocol has no graceful
 * shutdown), every in-flight request rejects with the recognisable
 * `EmbeddingsTimeoutError` instead of hanging forever, and the next call
 * lazily forks a fresh worker. The reaped worker's own `exit` event arrives
 * late — `handleWorkerExit`'s stale-worker guard turns it into the no-op it
 * is.
 */
const handleWorkerHung = (hung: ReturnType<typeof utilityProcess.fork>): void => {
  if (worker === hung) {
    worker = null;
    hung.kill();
  }
  rejectPending(new EmbeddingsTimeoutError('Embeddings worker timed out — restarted'));
};

const handleWorkerMessage = (message: WorkerResponse): void => {
  const request = pending.get(message.id);
  if (!request) return;
  switch (message.type) {
    case 'progress':
      request.renew();
      request.onProgress?.(message.info);
      break;
    case 'result':
      pending.delete(message.id);
      request.resolve(message.vectors);
      break;
    case 'done':
      pending.delete(message.id);
      request.resolve(undefined);
      break;
    case 'error':
      pending.delete(message.id);
      request.reject(new Error(message.message));
      break;
  }
};

const sendRequest = <T>(request: IdRequest, onProgress?: (info: ProgressInfo) => void): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const run = (): void => {
      let w: ReturnType<typeof utilityProcess.fork>;
      try {
        w = getWorker();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        startNext();
        return;
      }
      // Per-request liveness timer (see EMBEDDINGS_REQUEST_TIMEOUT_MS): any
      // reply for this id re-arms it, silence past the bound means the worker
      // is HUNG and gets reaped like a crash. Starts when the request starts
      // running, not while it waits in the queue.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const renew = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => handleWorkerHung(w), EMBEDDINGS_REQUEST_TIMEOUT_MS);
      };
      const settleResolve = (value: unknown): void => {
        clearTimeout(timer);
        resolve(value as T);
        startNext();
      };
      const settleReject = (error: Error): void => {
        clearTimeout(timer);
        reject(error);
        startNext();
      };
      renew();
      pending.set(request.id, { resolve: settleResolve, reject: settleReject, onProgress, renew });
      w.postMessage(request);
    };
    queue.push({ start: run, reject });
    if (!busy) {
      busy = true;
      startNext();
    }
  });

/**
 * Embeds a batch of texts in one call (mirrors `embeddings.api.ts`'s
 * `embedTexts` shape/signature so `embeddings.ts`'s `resolveEmbeddings` can
 * dispatch between the two uniformly). `pooling: 'mean', normalize: true` —
 * the library's own L2-normalization, same math `classification.classifier.ts`'s
 * `cosineSimilarity` already assumes every stored vector has had applied.
 * Actually computed in the worker; see its `embedTexts`.
 */
export const embedTextsLocal = (texts: string[], modelId: string): Promise<Float32Array[]> => {
  const id = nextRequestId++;
  return sendRequest<Float32Array[]>({ id, type: 'embed', texts, modelId });
};

/** Explicit, user-triggered download — loads (and caches, in the worker) the pipeline for a model id. */
export const requestDownload = (modelId: string, onProgress: (info: ProgressInfo) => void): Promise<void> => {
  const id = nextRequestId++;
  return sendRequest<void>({ id, type: 'download', modelId }, onProgress);
};

/**
 * Frees disk space — removes a downloaded model's cached files entirely and
 * evicts the worker's in-memory pipeline for it (so a later re-download, or
 * a stray classification attempt in flight, never keeps using deleted
 * files). Safe to call on a model that isn't downloaded (no-op); safe to
 * call before the worker has ever been forked (nothing to evict).
 */
export const deleteModel = (modelId: string): void => {
  worker?.postMessage({ type: 'evict', modelId } satisfies WorkerRequest);
  fs.rmSync(path.join(getModelsCacheDir(), modelId), { recursive: true, force: true });
};

/**
 * App-quit path: reaps the lazily-forked worker and rejects every in-flight
 * request, so nothing stays pending on a worker that is about to die. The
 * worker protocol has no graceful 'shutdown' message, so this is a hard
 * `kill()` (the in-memory pipeline is discarded with the process). Safe to
 * call when the worker was never forked (no-op). The killed worker's own
 * `exit` event still fires `handleWorkerExit`, which no-ops — the `worker`
 * ref was already cleared and `pending` is empty by then.
 */
export const shutdown = (): void => {
  if (!worker) return;
  const w = worker;
  worker = null;
  const error = new Error('Embeddings worker shut down');
  // Queued requests never started — reject them first so settling the active
  // one doesn't start them (and fork a worker) during quit.
  for (const queued of queue.splice(0)) queued.reject(error);
  rejectPending(error);
  w.kill();
};

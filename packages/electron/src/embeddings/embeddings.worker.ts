import { pipeline, env, type FeatureExtractionPipeline, type ProgressInfo } from '@huggingface/transformers';
import { LOCAL_EMBEDDING_DTYPE } from '@lrd-chat/shared/constants';
import type { WorkerRequest } from './embeddings.protocol.js';

/**
 * `utilityProcess.fork()` entry point — the ONLY place `@huggingface/transformers`
 * (and its native `onnxruntime-node` backend, `device: 'cpu'`) runs. Moved out of
 * the main process (where this used to live, in `ipc/localEmbeddings.ts`) because
 * two problems were empirically confirmed there:
 *
 * 1. `onnxruntime-node`'s native code blocks the event loop almost completely
 *    during load/inference (measured: a 50ms timer ticked once during a 316ms
 *    pipeline load) — in the main process, that's the whole app freezing, since
 *    main IS the window/rendering process.
 * 2. It can native-crash (observed: `SIGTRAP` inside `onnxruntime::BFCArena::Extend`
 *    on a failed allocation) — in the main process, that takes the whole app with
 *    it. In this separate OS process, only this worker dies; the bridge
 *    (`embeddings/embeddings.local.ts`) sees a clean `exit` event and lazily respawns on
 *    the next call, same as it already lazily re-forks on first use.
 *
 * Never imports `electron` — a `utilityProcess` is a plain Node environment with
 * no `app` API, so the model cache dir is handed over once via the `init`
 * message instead of calling `app.getPath('userData')` here.
 */

const pipelines = new Map<string, Promise<FeatureExtractionPipeline>>();

const getPipeline = (modelId: string, onProgress?: (info: ProgressInfo) => void): Promise<FeatureExtractionPipeline> => {
  let p = pipelines.get(modelId);
  if (!p) {
    // Only one local model is normally active at a time (the user's current
    // Settings selection) — evict every other cached pipeline before loading
    // a new one, so trying/switching between the curated models never lets
    // resident memory grow unbounded (worst case otherwise: all 3 bundled
    // models loaded at once, ~400MB combined).
    for (const old of pipelines.values()) {
      old.then((loaded) => loaded.dispose()).catch(() => {});
    }
    pipelines.clear();
    // See the original file-header rationale this comment replaces: `dtype` must
    // be explicit, or `device: 'cpu'` silently loads ~4x larger full-precision
    // fp32 weights instead of the quantized file `LOCAL_EMBEDDING_MODELS`' sizes
    // actually describe.
    p = pipeline('feature-extraction', modelId, {
      device: 'cpu',
      dtype: LOCAL_EMBEDDING_DTYPE,
      ...(onProgress ? { progress_callback: onProgress } : {}),
    });
    pipelines.set(modelId, p);
  }
  return p;
};

/**
 * Max texts per single `extractor(...)` run. Callers send up to 50 texts (a
 * centroid rebuild) — one `Run()` that large makes onnxruntime's memory arena
 * grow by the whole padded batch and can abort the process (see the
 * `BFCArena::Extend` note above). Chunking here bounds the allocation of any
 * one run for EVERY caller; same value `runCalibration` already settled on.
 */
const MAX_TEXTS_PER_RUN = 8;

const embedTexts = async (texts: string[], modelId: string): Promise<Float32Array[]> => {
  const extractor = await getPipeline(modelId);
  const vectors: Float32Array[] = [];
  for (let start = 0; start < texts.length; start += MAX_TEXTS_PER_RUN) {
    const chunk = texts.slice(start, start + MAX_TEXTS_PER_RUN);
    const output = await extractor(chunk, { pooling: 'mean', normalize: true });
    const dim = output.dims[output.dims.length - 1];
    const data = output.data as Float32Array;
    chunk.forEach((_, i) => vectors.push(data.slice(i * dim, (i + 1) * dim)));
  }
  return vectors;
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

process.parentPort.on('message', (e) => {
  const message = e.data as WorkerRequest;
  switch (message.type) {
    case 'init':
      env.cacheDir = message.cacheDir;
      return;
    case 'evict':
      pipelines.delete(message.modelId);
      return;
    case 'embed':
      embedTexts(message.texts, message.modelId)
        .then((vectors) => process.parentPort.postMessage({ id: message.id, type: 'result', vectors }))
        .catch((error: unknown) =>
          process.parentPort.postMessage({ id: message.id, type: 'error', message: errorMessage(error) }),
        );
      return;
    case 'download':
      getPipeline(message.modelId, (info) => process.parentPort.postMessage({ id: message.id, type: 'progress', info }))
        .then(() => process.parentPort.postMessage({ id: message.id, type: 'done' }))
        .catch((error: unknown) =>
          process.parentPort.postMessage({ id: message.id, type: 'error', message: errorMessage(error) }),
        );
      return;
  }
});

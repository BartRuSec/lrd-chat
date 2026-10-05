import type { ProgressInfo } from '@huggingface/transformers';

/**
 * Message protocol between the main-process bridge (`embeddings/embeddings.local.ts`)
 * and the `utilityProcess` worker (`embeddingsWorker.ts`) that actually loads
 * `@huggingface/transformers`/`onnxruntime-node` and runs inference. Kept in
 * its own file so both ends share the same types without the worker needing
 * to import anything from `ipc/` (it never imports `electron` values at all
 * — see `embeddingsWorker.ts`'s own doc comment for why).
 *
 * `embed`/`download` carry a request `id` the bridge uses to correlate a
 * `WorkerResponse` back to its caller — requests can be in flight
 * concurrently (e.g. a download alongside a classify call). `init`/`evict`
 * are fire-and-forget, order-preserved by the underlying port, so they never
 * need a response.
 */
export type WorkerRequest =
  | { type: 'init'; cacheDir: string }
  | { type: 'evict'; modelId: string }
  | { id: number; type: 'embed'; texts: string[]; modelId: string }
  | { id: number; type: 'download'; modelId: string };

export type WorkerResponse =
  | { id: number; type: 'result'; vectors: Float32Array[] }
  | { id: number; type: 'progress'; info: ProgressInfo }
  | { id: number; type: 'done' }
  | { id: number; type: 'error'; message: string };

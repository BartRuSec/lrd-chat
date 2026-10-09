# embeddings module

Purpose: resolves which embeddings backend (local on-device model, or the chat connection's API)
a classification call should use, and owns both backend implementations. Table-less — no
`embeddings.data.ts`.

## Public API (from `embeddings.ts` — the single entry point; never import
## `embeddings.api.ts`/`embeddings.local.ts` directly from outside this module)
- `resolveEmbeddings(config)` — the one dispatch point. Returns `{ key, embed }` or `null` if
  nothing is usable. `key` becomes the stored `embedding_model` (encodes both model id and
  provider — switching either invalidates every cached centroid identically).
- `isModelDownloaded(modelId)`, `requestDownload(modelId, onProgress)`, `deleteModel(modelId)` —
  local-model lifecycle, re-exported from `embeddings.local.ts` for `ipc/ipc.registry.ts`.
- `shutdown()` — app-quit path (re-exported from `embeddings.local.ts` for `main.ts`'s
  `before-quit` cleanup): reaps the lazily-forked worker and rejects every in-flight request. The
  worker protocol has NO graceful 'shutdown' message, so this is a hard `utilityProcess.kill()`
  (the in-memory pipeline dies with the process). No-op when the worker was never forked; the
  killed worker's own `exit` event still reaches `handleWorkerExit`, which no-ops (the `worker`
  ref and `pending` are already cleared).
- `EmbeddingsTimeoutError` — re-exported from `embeddings.local.ts` (the recognisable
  "worker hung" rejection): `classification/classification.ts` imports it through this entry
  point to `instanceof`-distinguish a timeout from any other failure.
- `listLocalEmbeddingModels()` — the `embed:listModels` orchestration (moved here from `ipc/`):
  every known local model, annotated with its real on-disk download state.
- `EMBEDDINGS_EVENTS` — this module's own IPC channel/handler pairs (`embed:listModels`,
  `embed:deleteModel`), registered by `ipc/ipc.registry.ts` (see "IPC
  surface" below).

`embeddings.ts` itself directly implements `resolveEmbeddings` (this module's primary job) and
`listLocalEmbeddingModels`, and only re-exports the handful of local-model-lifecycle functions
`ipc/ipc.registry.ts` and `main.ts` (the quit-time `shutdown`) need, plus the
`EmbeddingsTimeoutError` class for `classification`'s timeout recognition — `embedTexts`/
`embedTextsLocal` themselves are never re-exported,
since nothing outside this module calls them directly anymore (they used to be imported straight
into `ipc/` before `resolveEmbeddings` moved here too).

## Data & persistence
None — table-less module.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring, all from one place:
`ipc/ipc.registry.ts`'s `registerAllHandlers` registers this module's own `EMBEDDINGS_EVENTS`
(`embed:listModels`/`embed:deleteModel`); `embed:downloadModel` is the one
exception, staying hand-written there since it needs `event.sender` for progress push.
`resolveEmbeddings` itself is called from `ipc/ipc.registry.ts` too, but indirectly — via
`classification/classification.ts`'s `categor:classifySession`/`classifyAll`/`refreshCentroids`/
`calibrateMatching`, and via `sessions/sessions.ts`'s `session:setCategory` (manual-move centroid
fold/unfold) — both cross-module calls, not channels this module owns.

## Invariants / business rules
- `resolveEmbeddings` never throws — it returns `null` for every "not configured/not ready"
  condition (no local model downloaded, wrong `apiType`, missing model/endpoint). Callers treat
  `null` as "skip classification for this call," never as an error.
- The local backend's actual model load/inference runs in a separate `utilityProcess`
  (`embeddings.worker.ts`), not in the main process — `onnxruntime-node`'s native code blocks the
  event loop almost completely during load and can native-crash; isolating it means only the
  worker dies, not the whole app. `embeddings.local.ts` is the bridge: it forks the worker lazily,
  correlates requests by id (a download and a classify call can be in flight together), rejects
  in-flight requests with a readable error on a crash instead of hanging, and reaps the worker on
  quit (`shutdown` — a hard `kill()`, since the protocol has no graceful shutdown message; the
  next call after a *crash* would lazily fork a fresh worker, which at quit time never comes).
- A per-request liveness timer (`EMBEDDINGS_REQUEST_TIMEOUT_MS` — 120_000 ms of SILENCE, re-armed
  by ANY reply for that request — a progress tick, a result, an error — so a slow model download
  that keeps reporting, or a legitimately large batch, never trips it) catches a HUNG worker: one
  blocked in native code that neither replies nor exits (a crash would have fired `exit`). It is
  reaped exactly like a crash — hard `kill()`, every in-flight request rejected with the
  recognisable `EmbeddingsTimeoutError`, next call lazily forks a fresh worker — and
  `handleWorkerExit`'s stale-worker guard (ignore any `exit` from a worker that is no longer the
  current one) makes the reaped worker's late `exit` a no-op, so it can never reject a request
  already riding the fresh worker.
- `isModelDownloaded` checks specifically for the quantized (`dtype: q8`) `.onnx` file, not just
  any `.onnx` file — a stale full-precision-only cache must report "not downloaded."

## Known gotchas
- `electron.vite.config.ts`'s second lib entry point for the worker bundle must point at
  `packages/electron/src/embeddings/embeddings.worker.ts` — if this file ever moves again, that
  config line needs updating too, or the build silently produces a stale/missing worker bundle.
  The runtime fork path (`path.join(__dirname, 'embeddingsWorker.js')` in `embeddings.local.ts`)
  does NOT need to change when the source moves, since Vite flattens both entries into the same
  output directory regardless of source subfolder.
- `resolveEmbeddings`'s own dispatch logic has direct unit coverage in `embeddings.test.ts`
  (mocking its own private siblings). `classification/classification.test.ts` *also* exercises the
  same logic end-to-end through the real (unmocked) `resolveEmbeddings`, stubbing only the two
  backend primitives two levels down (`embeddings.api.js`/`embeddings.local.js` directly) — a
  deliberate, documented exception to "never import a private file from outside the module" that
  applies to test files only (see root plan's "Enforcing the entry-point rule"). Don't assume this
  module's only test coverage is the direct one.

## Cross-module dependencies
- Calls into: nothing outside `embeddings/`.
- Called by: `ipc/ipc.registry.ts` (model lifecycle), `main.ts` (the `before-quit` worker
  `shutdown`), `classification/classification.ts` and `sessions/sessions.ts` (`resolveEmbeddings`,
  for classification and manual-move centroid fold/unfold respectively) — all through
  `embeddings.ts`.
- Exceptions to "logic-to-logic only": none in production code. Test-only exception noted above.

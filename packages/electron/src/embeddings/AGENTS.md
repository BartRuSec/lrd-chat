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
  local-model lifecycle, re-exported from `embeddings.local.ts` for `ipc/localEmbeddings.ts`.

`embeddings.ts` itself directly implements `resolveEmbeddings` (this module's primary job) and
only re-exports the handful of local-model-lifecycle functions another module (`ipc/localEmbeddings.ts`)
needs — `embedTexts`/`embedTextsLocal` themselves are never re-exported, since nothing outside
this module calls them directly anymore (they used to be imported straight into `ipc/categories.ts`
before `resolveEmbeddings` moved here too).

## Data & persistence
None — table-less module.

## IPC surface
None directly. `ipc/localEmbeddings.ts` registers `embed:*` channels, calling this module's
`isModelDownloaded`/`requestDownload`/`deleteModel`. `resolveEmbeddings` itself is called from
`ipc/categories.ts` (`categor:classifySession`/`classifyAll`/`refreshCentroids`) and `ipc/sessions.ts`
(`session:setCategory`'s manual-move centroid fold/unfold) — both cross-module calls, not channels
this module owns.

## Invariants / business rules
- `resolveEmbeddings` never throws — it returns `null` for every "not configured/not ready"
  condition (no local model downloaded, wrong `apiType`, missing model/endpoint). Callers treat
  `null` as "skip classification for this call," never as an error.
- The local backend's actual model load/inference runs in a separate `utilityProcess`
  (`embeddings.worker.ts`), not in the main process — `onnxruntime-node`'s native code blocks the
  event loop almost completely during load and can native-crash; isolating it means only the
  worker dies, not the whole app. `embeddings.local.ts` is the bridge: it forks the worker lazily,
  correlates requests by id (a download and a classify call can be in flight together), and
  rejects in-flight requests with a readable error on a crash instead of hanging.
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
  (mocking its own private siblings). `ipc/categories.test.ts` *also* exercises the same logic
  end-to-end through the real (unmocked) `resolveEmbeddings`, stubbing only the two backend
  primitives two levels down (`embeddings.api.js`/`embeddings.local.js` directly) — a deliberate,
  documented exception to "never import a private file from outside the module" that applies to
  test files only (see root plan's "Enforcing the entry-point rule"). Don't assume this module's
  only test coverage is the direct one.

## Cross-module dependencies
- Calls into: nothing outside `embeddings/`.
- Called by: `ipc/localEmbeddings.ts` (model lifecycle), `ipc/categories.ts` and `ipc/sessions.ts`
  (`resolveEmbeddings`, for classification and manual-move centroid fold/unfold respectively) —
  all through `embeddings.ts`.
- Exceptions to "logic-to-logic only": none in production code. Test-only exception noted above.

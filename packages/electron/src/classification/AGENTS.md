# classification module

Purpose: embedding-based auto-classification of chat sessions into categories — scoring a
session against every active category's cached centroid, committing matches, keeping those
centroids fresh, and a read-only calibration test that suggests better threshold/margin values
from the user's own data. Table-less: no `classification.data.ts` (it owns no table of its own).

## Public API (from `classification.ts` — the single entry point; never import
## `classification.centroid.ts` / `classification.calibration.ts` / `classification.classifier.ts` directly, even though you can see them here)
- `classifySession(params)` — classifies ONE session by embedding similarity. Never throws —
  always resolves to a result object, even on a bad/unreachable embeddings backend.
- `classifyAllSessions(limit?)` — "Autoclassify": classifies every currently-
  unassigned session at once, each to its own single best-matching category. Embeddings config
  (provider/model/floor/margin/autoClassifyEnabled) is main-process-owned — read from the
  settings module here, never passed in. A timed-out embeddings backend (the local worker
  hanging — recognised specifically as `EmbeddingsTimeoutError` in its catch, imported through
  `embeddings/embeddings.ts`) is reported as the skipped batch `{ checked, assigned: 0 }`, never
  thrown; other unexpected errors still throw the function's own
  `Failed to classify sessions` message.
- `refreshCentroids()` — eagerly re-indexes stale category centroids after a
  model/provider switch, instead of waiting for the next `classifySession`/`classifyAllSessions`
  call to do it lazily. Fire-and-forget; never throws. Embeddings config read from settings.
- `checkCalibrationEligibility()`, `runCalibration(resolved, currentFloor, currentMargin)` —
  re-exported from `classification.calibration.ts`.
- `calibrateMatching()` — resolves the embeddings backend (via
  `embeddings/embeddings.ts`'s `resolveEmbeddings`) and applies the floor/margin defaults, then
  delegates to `runCalibration`. Floor/margin come from the settings module, not a parameter. Moved here from `ipc/` — the defaulting is a classification
  policy, not an IPC concern.
- `centroidRebuildScheduler`, `CentroidRebuildListener` — re-exported from
  `classification.centroid.ts`, for `ipc/ipc.registry.ts`'s renderer broadcast.
- `foldSessionIntoCategoryCentroid`, `unfoldSessionFromCategoryCentroid` — re-exported from
  `classification.centroid.ts`, for `sessions/sessions.category.ts`'s manual-move orchestration.
- `sessionEmbeddingText`, `withE5Prefix` — re-exported from `classification.classifier.ts`,
  for the same caller.
- `CLASSIFICATION_CATEGORY_EVENTS` — this module's `categor:*` IPC channel/handler list,
  registered by `ipc/ipc.registry.ts` (see "IPC surface" below). Failure contract per entry: `classifyAll`
  (`'classify sessions'`) and `calibrateMatching` (`'calibrate matching'`) declare an `errorContext`
  and reject via `wrapIpc`; `refreshCentroids` is a background fire-and-forget channel that never
  rejects — it logs the error and resolves, so it declares no `errorContext`. `classifySession` has no
  channel: `turns/turns.post.ts` calls it directly after a successful turn, and it never throws
  (`skipped` on any failure). (An embeddings timeout in `classifyAllSessions` is reported as the skipped batch
  `{ checked, assigned: 0 }` instead of rejecting.)

`classification.ts` directly implements `classifySession`/`classifyAllSessions`/
`refreshCentroids`/`calibrateMatching` (this module's primary callable operations, moved here
from `ipc/`) — everything else is a pass-through re-export from a private sibling.

## Data & persistence
Owns no table. All reads/writes go through each owning module's single `.data.ts` entry point —
see the read/write exceptions below.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring. `ipc/ipc.registry.ts`
registers this module's own `CLASSIFICATION_CATEGORY_EVENTS` under the `categor:*` prefix (not
`classification:*` — the channel groups by feature area, not by owning module):
`categor:classifyAll`, `categor:refreshCentroids`,
`categor:checkCalibrationEligibility`, `categor:calibrateMatching`.

## Invariants / business rules
- `classifySession`/`classifyAllSessions` never throw past their own boundary for an
  embeddings-backend failure — a bad/unreachable backend, or a hung local worker timing out
  (recognised as `EmbeddingsTimeoutError` in `classifyAllSessions`'s catch and returned as
  `{ checked, assigned: 0 }`), is caught and reported as `{ outcome: 'skipped', ... }` /
  `{ checked, assigned: 0 }`, since these run well after the triggering turn was already
  persisted. (`classifyAllSessions` still throws its own `Failed to classify sessions` message
  for NON-embeddings unexpected errors, e.g. a db failure mid-batch.)
- `getActiveClassifiableCategories` filters on the EXACT embedding source (model id + provider),
  not just "has an embedding" — a category whose vector came from a different model/provider sits
  out classification until its centroid is rebuilt, rather than being compared incorrectly.
- Exactly one function opens a transaction in any call chain (`commitAutoClassifications`, via raw
  `BEGIN`/`COMMIT` — predates `db/transaction.ts`'s `withTransaction` helper, not yet migrated);
  `commitAutoClassification` itself stays transaction-naive since `classifySession` also calls it
  standalone, outside any transaction.
- `checkCalibrationEligibility`'s three-table JOIN (categories/sessions/messages) stays as local
  raw SQL in `classification.calibration.ts` — no single natural table-owner, and splitting the
  JOIN would force N+1 queries for purity's sake. (The two pure per-row reads that used to sit
  here are now in their owning modules' `.data.ts`, reached via the read exception:
  `runCalibration`'s category-by-ids SELECT → `categories.data.ts`'s `getCategoriesByIds`, and
  `commitAutoClassification`'s `category_id` guard read → `sessions.data.ts`'s
  `getSessionCategoryId`.)

## Known gotchas
This module has THREE separate, narrower-than-"logic-to-logic" exceptions — don't conflate them:

- **Read exception**: this module may call `categories/categories.data.ts`, `sessions/sessions.data.ts`,
  and `messages/messages.data.ts` directly — each module's single persistence entry point — for
   cross-table analytical reads that don't belong to any one module's own workflow: plain reads
   `getCategoriesNeedingEmbedding`, `categoryHasEmbedding`, `getActiveClassifiableCategoryEmbeddings`,
   `getCategoriesByIds` (from `categories.data.ts`); `getRecentSessionIdsInCategory`,
   `getRecentSessionIdsInCategories`, `getUnassignedSessionIds`, `getSession`,
   `getSessionCategoryId` (from `sessions.data.ts`); `getFirstExchangeTextBatch` (from
   `messages.data.ts`). It must never import another module's **logic** entry (`categories.ts`,
   `sessions.ts`, `messages.ts`) for this — only `.data.ts` entries. `commitAutoClassification`
   reads `sessions.data.ts`'s `getSessionCategoryId` and `runCalibration` reads
   `categories.data.ts`'s `getCategoriesByIds` — both are plain reads within this same exception,
   no new rule.
- **Write exception — categories' embedding columns**: `setCategoryEmbedding`,
  `foldSessionIntoCategoryCentroid`, `foldSessionsIntoCategoryCentroid`,
  `unfoldSessionFromCategoryCentroid` all WRITE to `categories`' `embedding`/`embedding_model`/
  `embedding_count` columns via `categories.data.ts` (re-exported from `categories.embedding.data.ts`)
  — a write, not a read, even though it's reached the same way as the read exception above. Kept
  separate here because a write bypassing a module's own entry is a stronger exception than a read,
  per this plan's convention (see `sessions/AGENTS.md`'s parallel write exception below).
- **Write exception — session category assignment**: `classification.centroid.ts`'s
  `commitAutoClassification` writes to `sessions` via `sessions.data.ts`'s `setSessionCategoryRow`
  directly, bypassing `sessions.ts`'s `moveSessionToCategory` fold orchestration entirely —
  bulk/auto classification folds separately in its own batched step
  (`foldSessionIntoCategoryCentroid`/`foldSessionsIntoCategoryCentroid`), and going through
  `moveSessionToCategory` would both nest a transaction and double-fire the fold. The call site
  carries a comment pointing back to `sessions/AGENTS.md`; don't remove it without re-reading why.

`foldSessionIntoCategoryCentroid`/`foldSessionsIntoCategoryCentroid`/`unfoldSessionFromCategoryCentroid`
are now near-total pass-throughs to `categories.embedding.data.ts` (the actual read-modify-write
arithmetic on the `embedding`/`embedding_count` columns lives there, self-contained — it does NOT
import this module's vector-math helpers, to avoid a `categories/` → `classification/` dependency
running the wrong direction). `classification.centroid.ts` still owns `rebuildCategoryCentroid`
(calls `classification.classifier.ts`'s `sumVectors`, then `categories.data.ts`'s
`setCategoryEmbedding`) and `getActiveClassifiableCategories` (calls `categories.data.ts`'s raw
decode, then `normalizeVector`) — the composition of persistence + vector math stays here, not
in `categories/`.
- `getCategoryMemberCount` was removed from this module entirely (not just renamed) —
  `sessions/sessions.category.ts` now answers "how many sessions sit in category X" from its own
  sibling `sessions.data.ts`'s `getSessionCountInCategory` instead of reaching into classification
  for a sessions-domain question. `getSessionFirstExchangeText` was also removed (dead since an
  earlier phase redirected its one caller to `messages.ts`'s `getFirstExchangeText`); its coverage
  lives in `messages/messages.data.test.ts`.

## Cross-module dependencies
- Calls into: `embeddings/embeddings.js`
   (`resolveEmbeddings`), plus the read/write exceptions above.
- Called by: `ipc/ipc.registry.ts` (all `categor:classify*`/`refreshCentroids`/`calibrat*`/
  `checkCalibrationEligibility` channels), `sessions/sessions.category.ts` (`foldSessionIntoCategoryCentroid`,
  `unfoldSessionFromCategoryCentroid`, `centroidRebuildScheduler`, `sessionEmbeddingText`, `withE5Prefix`).
- Exceptions to "logic-to-logic only": the one read exception and the two write exceptions
  documented above — kept as three separate items, not folded together, since a write bypassing
  another module's own orchestration is a stronger exception than a read.

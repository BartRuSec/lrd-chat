# categories module

Purpose: owns chat categories (folders) — plain CRUD, collapse state, and the
business rules around a category's embedding-based auto-classify participation
(cap enforcement, cache invalidation on content edits).

## Public API (from `categories.ts` — the single entry point; never import
## `categories.embedding.ts` directly, even though you can see it here)
- `createCategory(name)` — trims/validates a non-empty name, appends at the
  end of the sort order.
- `renameCategory(id, name)` — trims/validates, preserves description/active,
  always invalidates the cached embedding. Returns `null` for an unknown id.
- `setCategoryContent(id, content)` — replaces name/description/active
  wholesale; invalidates the cached embedding only if name/description
  actually changed; enforces `MAX_ACTIVE_CLASSIFY_CATEGORIES` when activating.
  Throws for an unknown id.
- `deleteCategory(id, mode)` — `'only'`: single DELETE, sessions unassigned
  via FK `ON DELETE SET NULL`. `'with-sessions'`: one transaction deleting
  every member session's FTS rows + row, then the category. Throws for an
  unknown id.
- `getAllCategories()`, `getCategory(id)`, `reorderCategories(orderedIds)`,
  `setCategoryCollapsed(id, collapsed)` — plain CRUD, re-exported from
  `categories.data.ts` unchanged.

`categories.ts` directly implements `createCategory`/`renameCategory`/
`setCategoryContent`/`deleteCategory` (this module's primary job) and calls
into the private `categories.embedding.ts` for the embedding-invalidation
decision and active-classify cap check — a genuinely separate concern (it's
about classification participation, not category identity/order).

## Data & persistence
Owns table: `categories`. All SQL lives in `categories.data.ts` (the single
data entry point, including `rowToCategory` — exported specifically for
`classification/`'s documented read exception, see below) and its private
sibling `categories.embedding.data.ts` (the `embedding`/`embedding_model`/
`embedding_count` columns: decode/encode, fold/unfold/rebuild writes, and
the active-classify-cap COUNT query — re-exported through `categories.data.ts`,
same split as `messages.data.ts` + `messages.search.data.ts`). Row shape is
in `categories.types.ts`.

## IPC surface
Registered by `ipc/categories.ts` (`categor:*` — note the truncated prefix,
pre-existing). The same file also registers `categor:classifySession`,
`categor:classifyAll`, `categor:refreshCentroids`,
`categor:checkCalibrationEligibility` — those call into `classification/`,
not this module; they live in `ipc/categories.ts` only because the channel
prefix groups by feature area, not by owning module.

## Invariants / business rules
- `MAX_ACTIVE_CLASSIFY_CATEGORIES` is enforced ONLY by `setCategoryContent`
  (via `categories.embedding.ts`'s `checkActiveClassifyCap`) — never by
  `createCategory`/`renameCategory`, which don't touch the active flag.
- A name/description change nulls the cached embedding (`embedding`,
  `embedding_model`, `embedding_count` columns) rather than recomputing it
  inline — stays instant/offline-capable; the next classification pass that
  consults the category lazily recomputes it. `renameCategory` always
  invalidates (the name always feeds the embedding text); `setCategoryContent`
  invalidates only if `contentChanged` (name or description actually differs).
- `setCategoryCollapsed` deliberately does NOT bump `updated_at` — it's a view
  setting, not category content. `writeCategoryContent` (the shared primitive
  behind rename/setContent) DOES bump it.
- `deleteCategory('only')` must NOT be wrapped in a transaction — the FK
  `ON DELETE SET NULL` relies on `getDb()`'s connection-level
  `PRAGMA foreign_keys = ON`, and that pragma is a no-op inside a
  transaction, so wrapping this single DELETE would silently leave
  `SET NULL` off.

## Known gotchas
- **Narrow exception**: `deleteCategory('with-sessions')` calls
  `sessions/sessions.data.ts`'s `deleteSessionRow` directly inside its own
  `withTransaction`, not `sessions/sessions.ts`'s public `deleteSession` —
  going through `deleteSession` would open a second, nested transaction
  (SQLite doesn't support nested `BEGIN`). Don't "fix" this call site to use
  the public API; it's intentional. Documented in both this file and
  `sessions/AGENTS.md`.
- `rowToCategory` is exported from `categories.data.ts` (not kept private)
  for `classification/classification.centroid.ts`'s documented read
  exception — it calls this module's `getCategoriesNeedingEmbedding`, which
  maps rows via `rowToCategory` itself, so classification never needs its
  own copy of the mapping.

## Cross-module dependencies
- Calls into: `sessions/sessions.ts` (`getSessionIdsByCategory`),
  `sessions/sessions.data.ts` (`deleteSessionRow` — the documented exception
  above), `messages/messages.ts` (`deleteFtsForSession`), `db/transaction.ts`
  (`withTransaction`).
- Called by: `ipc/categories.ts` (all `categor:list/create/rename/delete/
  reorder/setCollapsed/setContent` channels).
- Exceptions to "logic-to-logic only": the one documented above (writing
  `sessions.data.ts`'s `deleteSessionRow` directly instead of going through
  `sessions.ts`'s `deleteSession`). Separately, `classification/` has both a
  read exception (importing `categories.data.ts` directly — including the
  exported `rowToCategory` — for its own cross-table analytical reads) and a
  narrower write exception (writing this module's embedding columns via
  `setCategoryEmbedding`/`foldSessionIntoCategoryCentroid`/
  `foldSessionsIntoCategoryCentroid`/`unfoldSessionFromCategoryCentroid`,
  re-exported from `categories.embedding.data.ts`) — see
  `classification/AGENTS.md` for both, documented separately there.

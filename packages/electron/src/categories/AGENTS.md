# categories module

Purpose: owns chat categories (folders) — plain CRUD, collapse state, and the
business rules around a category's embedding-based auto-classify participation
(cap enforcement, cache invalidation on content edits).

## Public API (from `categories.ts` — the single entry point; never import
## `categories.embedding.ts` directly, even though you can see it here)
- `createCategory(name)` — trims/validates a non-empty name, appends at the
  end of the sort order.
- `renameCategory(id, name)` — trims/validates, preserves description/active,
  always invalidates the cached embedding. Throws for an unknown id.
- `setCategoryContent(id, content)` — replaces name/description/active
  wholesale; invalidates the cached embedding only if name/description
  actually changed; enforces `MAX_ACTIVE_CLASSIFY_CATEGORIES` when activating.
  Throws for an unknown id.
- `deleteCategory(id, mode)` — `'only'`: single DELETE, sessions unassigned
  via FK `ON DELETE SET NULL`. `'with-sessions'`: one outer transaction — the
  public `sessions.ts`'s `deleteSession` per member session (each nested call
  joins the outer transaction via `db/transaction.ts`'s savepoint
  re-entrancy), then the category. Throws for an unknown id.
- `getAllCategories()`, `getCategory(id)`, `reorderCategories(orderedIds)`,
  `setCategoryCollapsed(id, collapsed)` — plain CRUD, re-exported from
  `categories.data.ts` unchanged.
- `CATEGORY_EVENTS` — this module's own IPC channel/handler pairs, registered
  by `ipc/ipc.registry.ts` (see "IPC surface" below). Each entry points at a
  private `<fn>Channel` wrapper (e.g. `createCategoryChannel`), not the real
  function directly — see "Known gotchas" for why both exist.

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
`ipc/` is a dumb registration loop (`ipc/ipc.registry.ts`'s `registerEvents`) — it owns no
business logic, only wiring, plus one piece of genuinely IPC-only plumbing it still keeps:
bridging `classification/`'s centroid-rebuild scheduler to a renderer broadcast channel (see
`classification/AGENTS.md`). `ipc/ipc.registry.ts` registers this module's own `CATEGORY_EVENTS`
(`categor:*` — note the truncated prefix, pre-existing) plus `classification/classification.ts`'s
`CLASSIFICATION_CATEGORY_EVENTS` (`categor:classifySession`, `categor:classifyAll`,
`categor:refreshCentroids`, `categor:checkCalibrationEligibility`, `categor:calibrateMatching` —
those call into `classification/`, not this module; they're grouped under this channel prefix
because it groups by feature area, not by owning module).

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
- `deleteCategory('with-sessions')` calls the public `sessions.ts`'s
  `deleteSession` per member session from inside its own `withTransaction` —
  nested transactions are safe because `db/transaction.ts`'s `withTransaction`
  is re-entrant (the outer call owns `BEGIN`/`COMMIT`/`ROLLBACK`; each nested
  call nests via `SAVEPOINT f43sp_<depth>`, released on success and rolled
  back to on error).
- `rowToCategory` is exported from `categories.data.ts` (not kept private)
  for `classification/classification.centroid.ts`'s documented read
  exception — it calls this module's `getCategoriesNeedingEmbedding`, which
  maps rows via `rowToCategory` itself, so classification never needs its
  own copy of the mapping.
- **`*Channel` wrappers exist alongside the real functions, not folded into
  them.** `categor:*`'s `Failed to X: ${error}` user-facing context (what the
  pre-module-split IPC layer added in a try/catch around every handler) now
  lives in `categories.ts` as a private `createCategoryChannel`/
  `renameCategoryChannel`/etc. per channel — `CATEGORY_EVENTS` points at
  these, never at `createCategory`/`renameCategory` directly. This is
  deliberate, not duplication to clean up: `createCategory`/`renameCategory`/
  `deleteCategory`/`setCategoryContent` already throw a specific message for
  every failure case they know about (e.g. `` `renameCategory: unknown
  category id '${id}'` ``), and a direct/internal caller (and the direct-call
  tests in `categories.data.test.ts`) should keep seeing that plain message,
  not a double-wrapped one. Only the IPC-facing path needs the generic
  `Failed to X` safety net, for whatever failure mode a function doesn't
  already name itself (e.g. an unexpected DB error).

## Cross-module dependencies
- Calls into: `sessions/sessions.ts` (`getSessionIdsByCategory`,
  `deleteSession` — the latter nested inside this module's own
  `withTransaction`, safe via its savepoint re-entrancy),
  `db/transaction.ts` (`withTransaction`).
- Called by: `ipc/ipc.registry.ts` (all `categor:list/create/rename/delete/
  reorder/setCollapsed/setContent` channels).
- Exceptions to "logic-to-logic only": none left in this module — the former
  `sessions.data.ts`'s `deleteSessionRow` workaround was removed when
  `db/transaction.ts`'s `withTransaction` became re-entrant (see "Known
  gotchas"). Separately, `classification/` has both a
  read exception (importing `categories.data.ts` directly — including the
  exported `rowToCategory` — for its own cross-table analytical reads) and a
  narrower write exception (writing this module's embedding columns via
  `setCategoryEmbedding`/`foldSessionIntoCategoryCentroid`/
  `foldSessionsIntoCategoryCentroid`/`unfoldSessionFromCategoryCentroid`,
  re-exported from `categories.embedding.data.ts`) — see
  `classification/AGENTS.md` for both, documented separately there.

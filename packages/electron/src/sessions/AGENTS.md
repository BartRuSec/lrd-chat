# sessions module

Purpose: owns chat sessions — persistence, forking/splitting, and manual category assignment
(including the centroid fold/unfold/rebuild orchestration that follows a manual move).

## Public API (from `sessions.ts` — the single entry point; never import
## `sessions.category.ts` directly, even though you can see it here)
- `createSession(session)`, `renameSession(id, name)`, `getSession(id)`, `getAllSessions()`,
  `reorderSessions(orderedIds)` — plain CRUD, re-exported from `sessions.data.ts` unchanged.
- `deleteSession(id)` — own implementation: opens one transaction, clears the session's FTS shadow
  rows (`messages.ts`'s `deleteFtsForSession`) then deletes the row (`sessions.data.ts`'s
  `deleteSessionRow`); FK cascade removes messages/attachments.
- `forkSession(params)` — own implementation: copies a message range (+ attachments) from one
  session into a brand-new one, inside one transaction. Backs both "Fork" (`mode: 'prefix'`) and
  "Split" (`mode: 'suffix'`).
- `moveSessionToCategory(sessionId, categoryId, embeddingsConfig?)` — re-exported from the private
  `sessions.category.ts`. Manual category assignment (menu / drag & drop), plus a fire-and-forget
  centroid fold/unfold (or scheduled background rebuild for large categories) when an embeddings
  backend is usable.
- `generateSessionTitle(params)` — re-exported from the private `sessions.titling.ts`. Derives a
  short session title from the first exchange via a non-streaming LLM call.

`sessions.ts` directly implements `deleteSession`/`forkSession` (this module's primary lifecycle
operations — both need transaction + cross-module composition) and re-exports everything else.
`moveSessionToCategory` lives in a private sibling because it pulls in `embeddings/` and
`classification/` — a much heavier, different dependency profile than plain session lifecycle.
`generateSessionTitle` lives in its own private sibling for the same reason (a different dependency
— `ai/` — and a one-shot, not a persistence-triggering, operation).

## Data & persistence
Owns table: `sessions`. All SQL lives in `sessions.data.ts` — the single data entry point. Row
shape and `ForkSessionParams` are in `sessions.types.ts`.

## IPC surface
Registered by `ipc/sessions.ts` (`session:*`). `crypto.randomUUID()` for new session/fork ids is
generated in the IPC handler, not here — existing tests assert on it, and it's conventionally an
IPC-layer concern (the caller mints the id, same as `session:create`). `generateSessionTitle` is
the one exception: it's registered under `ai:generateTitle` in `ipc/ai.ts`, not `ipc/sessions.ts` —
the channel groups by feature area (title generation is user-visible as part of the AI flow), not
by owning module. See `ai/AGENTS.md`'s IPC surface note for the same exception from the other side.

## Invariants / business rules
- `messages_fts` has no FK to `messages`/`sessions`, so `deleteSession` clears it explicitly, in
  the same transaction as the row delete (not relying on cascade for the shadow table).
- `forkSession` does NOT call `messages.ts`'s `addMessage`/`addAttachment` — those hardcode
  `created_at: Date.now()` (and attachments only write 6 of 8 columns). It uses `messages.data.ts`'s
  structural `copyMessageWithFts`/`copyAttachmentsForMessage` (`INSERT ... SELECT ... WHERE id = ?`)
  so a fork can't silently drift from whatever columns `addMessage` happens to write.
- `setSessionCategoryRow`'s `position` parameter: `'end'` (default) for the manual/menu move path,
  `'start'` for auto-classification (a newly-matched session should surface first, not get buried).
- Transaction rule: `deleteSession` and `forkSession` are the only two functions here that open a
  transaction (via `db/transaction.ts`'s `withTransaction`); everything they call
  (`deleteSessionRow`, `deleteFtsForSession`, `copyMessageWithFts`, `copyAttachmentsForMessage`) is
  transaction-naive by design — SQLite doesn't support nested `BEGIN`.

## Known gotchas
- **Narrow exception**: `categories/categories.ts`'s `deleteCategory('with-sessions')` calls
  `sessions.data.ts`'s `deleteSessionRow` directly, inside its own transaction, rather than this
  module's public `deleteSession` — going through `deleteSession` would open a second, nested
  transaction. Don't "fix" that call site to use the public API; it's intentional. Documented in
  both this file and `categories/AGENTS.md`.
- **Write exception**: `classification/classification.centroid.ts`'s `commitAutoClassification`
  calls `sessions.data.ts`'s `setSessionCategoryRow` directly, bypassing `moveSessionToCategory`'s
  fold orchestration entirely — bulk/auto classification folds separately in its own batched step,
  and going through `moveSessionToCategory` would both nest a transaction and double-fire the fold.
  The call site carries a comment pointing back here; don't remove it without re-reading why.
- `moveSessionToCategory` calls `messages/messages.ts`'s `getFirstExchangeText` directly
  (logic-to-logic, not an exception) — this used to be `classification/classification.centroid.ts`'s
  `getSessionFirstExchangeText` (removed in classification's own cleanup phase, since this was its
  only caller).
- `getSessionCountInCategory` (this module's own data-layer query) replaced
  `classification/classification.centroid.ts`'s `getCategoryMemberCount` for `moveSessionToCategory`'s
  cap check — "how many sessions sit in category X" is a sessions-domain question, so
  `sessions.category.ts` answers it from its own sibling `sessions.data.ts` instead of reaching
  into classification for it.

## Cross-module dependencies
- Calls into: `messages/messages.ts` (`deleteFtsForSession`, `getMessageIdsFromAnchor`,
  `copyMessageWithFts`, `copyAttachmentsForMessage`, `getFirstExchangeText`), `embeddings/embeddings.ts`
  (`resolveEmbeddings`), `classification/classification.ts` (`foldSessionIntoCategoryCentroid`,
  `unfoldSessionFromCategoryCentroid`, `centroidRebuildScheduler`, `sessionEmbeddingText`,
  `withE5Prefix` — the single classification entry point, not its private siblings), `ai/ai.ts`
  (`generateCompletion`, via `sessions.titling.ts`).
- Called by: `ipc/sessions.ts` (all channels except title generation), `ipc/categories.ts`
  (`getSession`, for `categor:classifySession`'s session lookup), `ipc/ai.ts`
  (`generateSessionTitle`, for `ai:generateTitle`).
- Exceptions to "logic-to-logic only": the two documented above (categories'
  `deleteSessionRow` call, classification's `setSessionCategoryRow` write).

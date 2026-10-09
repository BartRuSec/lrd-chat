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
- `createSessionFromInput(name, model, systemPrompt?)` / `forkSessionFromInput(sourceSessionId,
  anchorMessageId, mode, newName)` — adapt `session:create`'s/`session:fork`'s positional IPC args
  to `createSession`'s/`forkSession`'s object input, generating the new id(s). Moved here from
  `ipc/` — the id generation lives next to the function that needs it, not in the registration loop.
- `moveSessionToCategory(sessionId, categoryId)` — re-exported from the private
  `sessions.category.ts`. Manual category assignment (menu / drag & drop), plus a fire-and-forget
  centroid fold/unfold (or scheduled background rebuild for large categories) when an embeddings
  backend is usable. Embeddings config is main-process-owned — read from the settings module,
  never passed in.
- `generateSessionTitle(params)` — re-exported from the private `sessions.titling.ts`. Derives a
  short session title from the first exchange via a non-streaming LLM call. `params` is just
  `{ userMessage, aiResponse }` — endpoint/model/prompt/limits come from the settings module.
- `SESSION_EVENTS` — this module's own `session:*` IPC channel/handler pairs, registered by
  `ipc/ipc.registry.ts` (see "IPC surface" below). Each entry points at a private `<fn>Channel`
  wrapper (e.g. `deleteSessionChannel`), not the real function directly — the wrapper restores the
  exact `Failed to X: ${error}` user-facing context the pre-consolidation `ipc/` handlers added in
  a try/catch, kept separate so a direct/internal caller (e.g. `forkSession` calling `getSession`)
  still sees the plain error.
- `SESSION_AI_EVENTS` — `ai:generateTitle`'s channel/handler pair; real implementer is this
  module, not `ai/ai.ts`, registered by `ipc/ipc.registry.ts` (see "IPC surface" below).

`sessions.ts` directly implements `deleteSession`/`forkSession` (this module's primary lifecycle
operations — both need transaction + cross-module composition), the two `*FromInput` IPC adapters,
and `SESSION_EVENTS`; everything else is re-exported. `moveSessionToCategory` lives in a private
sibling because it pulls in `embeddings/` and `classification/` — a much heavier, different
dependency profile than plain session lifecycle. `generateSessionTitle` lives in its own private
sibling for the same reason (a different dependency — `ai/` — and a one-shot, not a
persistence-triggering, operation).

**Export note:** `createSessionFromInput` is exported as the `session:create` IPC-handler surface
(the channel is registered via the private `createSessionChannel` wrapper) and is imported
directly by `sessions.data.test.ts` — it must stay exported.

## Data & persistence
Owns table: `sessions`. All SQL lives in `sessions.data.ts` — the single data entry point. Row
shape and `ForkSessionParams` are in `sessions.types.ts`.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring, registered from one
place: `ipc/ipc.registry.ts`'s `registerAllHandlers`. It registers this module's own
`SESSION_EVENTS` (`session:*`, including `session:create`/`session:fork` via the `*FromInput`
adapters) plus `messages/messages.ts`'s `MESSAGE_SESSION_EVENTS` (`session:search` — real
implementer is `messages/`, just grouped under this channel prefix). `SESSION_AI_EVENTS` is the
one exception on the other side: `registerAllHandlers` registers it alongside `ai/ai.ts`'s own
`AI_EVENTS` (see `ai/AGENTS.md`'s IPC surface note) — the channel groups by feature area (title
generation is user-visible as part of the AI flow), not by owning module.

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
- Called by: `ipc/ipc.registry.ts` (`SESSION_EVENTS`/`SESSION_AI_EVENTS` — every `session:*` channel
  and `ai:generateTitle`), `classification/classification.ts` (`getSession`, for
  `classifySession`'s session lookup).
- Exceptions to "logic-to-logic only": the two documented above (categories'
  `deleteSessionRow` call, classification's `setSessionCategoryRow` write).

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
  short session title from the first exchange via a non-streaming LLM call. `params` is
  `{ messages, mode }` — endpoint/model/prompt/limits come from the settings module.
- `SESSION_EVENTS` — this module's own `session:*` IPC channel/handler pairs, registered by
  `ipc/ipc.registry.ts` (see "IPC surface" below). Each entry declares a module-owned `errorContext`
  (`'create session'`, …) that `wrapIpc` turns into `Failed to <context>: <message>`; the private
  `<fn>Channel` handlers hold only what a channel adds (the post-commit `notifyChanged`), so a
  direct/internal caller (e.g. `forkSession` calling `getSession`) still sees the plain error.
- `generateSessionTitle(params)` / `generateHeuristicTitle(userMessage)` — AI and heuristic session titles. Called by `turns/turns.post.ts` after a successful turn (`mode: 'initial'`, capped transcript of the opening exchange incl. tool calls). The `session:regenerateTitle` channel (menu "Regenerate title") calls it with `mode: 'full'` — the whole chat trimmed to the context window (`@lrd-chat/shared/tokenBudget`).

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
implementer is `messages/`, just grouped under this channel prefix).

## Invariants / business rules
- `messages_fts` has no FK to `messages`/`sessions`, so `deleteSession` clears it explicitly, in
  the same transaction as the row delete (not relying on cascade for the shadow table).
- `forkSession` does NOT call `messages.ts`'s `addMessage`/`addAttachment` — those hardcode
  `created_at: Date.now()` (and attachments only write 6 of 8 columns). It uses `messages.data.ts`'s
  structural `copyMessageWithFts`/`copyAttachmentsForMessage` (`INSERT ... SELECT ... WHERE id = ?`)
  so a fork can't silently drift from whatever columns `addMessage` happens to write.
- `setSessionCategoryRow`'s `position` parameter: `'end'` (default) for the manual/menu move path,
  `'start'` for auto-classification (a newly-matched session should surface first, not get buried).
- Pinning (`sessions.pinned`, `setSessionPinnedRow`, channel `session:setPinned`): pin clears `category_id` and places the chat at `MIN(sort_order) - 1` (top of the pinned block); unpin keeps it at the top of the root list. `setSessionCategoryRow` with a non-null category resets `pinned` to 0. Pinned order = shared `sort_order`; the renderer (`buildSessionGroups`) splits pinned out, so `reorderSessions` needs no pinned awareness. The channel handler routes through `moveSessionToCategory(id, null)` first when the chat has a category, for the centroid unfold.
- Transaction rule: `deleteSession` and `forkSession` are the only two functions here that open a
  transaction (via `db/transaction.ts`'s `withTransaction`); everything they call
  (`deleteSessionRow`, `deleteFtsForSession`, `copyMessageWithFts`, `copyAttachmentsForMessage`) is
  transaction-naive. `withTransaction` is re-entrant (the outermost call owns
  `BEGIN`/`COMMIT`/`ROLLBACK`, nested calls nest via `SAVEPOINT f43sp_<depth>`), so
  `deleteSession` may be called from inside another `withTransaction` —
  `categories.deleteCategory('with-sessions')` does exactly that.

## Known gotchas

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
- Called by: `ipc/ipc.registry.ts` (`SESSION_EVENTS` — every `session:*` channel) and `turns/turns.post.ts` (`generateSessionTitle`/`generateHeuristicTitle`).
- Exceptions to "logic-to-logic only": the one documented above (classification's
  `setSessionCategoryRow` write).

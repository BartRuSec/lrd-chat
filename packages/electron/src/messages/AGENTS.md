# messages module

Purpose: owns chat messages and their attachments — persistence, full-text search, and the
"first exchange" text classification uses to represent a session.

## Public API (from `messages.ts` — the single entry point; never import
## `messages.search.data.ts` directly, even though you can see it here)
- `getMessages(sessionId)` — a session's messages in insertion order, with attachment metadata attached.
- `addMessage(message)` — persists one message; indexes it into FTS unless it's a `system` role.
- `deleteMessagesFrom(sessionId, anchorMessageId)` — deletes a message and everything after it (by
  insertion order) — backs the "revert" action on a user message bubble.
- `addAttachment(attachment)`, `getAttachmentForPrepare(id)`, `setAttachmentExtraction(id, text, by)`,
  `getFile(id)` — attachment CRUD and the cached-extraction read/write path.
- `searchSessionsByContent(rawQuery)` — full-text search across all sessions, backing `session:search`.
- `getFirstExchangeText(sessionId)` / `getFirstExchangeTextBatch(sessionIds)` — a session's first
  user message + first assistant reply. Used by `sessions/sessions.category.ts`'s
  `moveSessionToCategory`; `classification/`'s own (not yet migrated) call sites still have their
  own duplicate copies of this query until classification's cleanup phase.
- `deleteFtsForSession(sessionId)`, `getMessageIdsFromAnchor(sessionId, anchorRowId, mode)`,
  `copyMessageWithFts(oldId, newSessionId, newId, role)`, `copyAttachmentsForMessage(oldId, newId)`
  — transaction-naive primitives used only by `sessions/sessions.ts`'s `deleteSession`/`forkSession`,
  which compose them inside their own transaction.

`messages.ts` has no implementation of its own today — every export is a straight re-export from
`messages.data.ts`, since no business rule exists yet for this module. If one is ever added (e.g.
validation, a retention policy), it goes directly in `messages.ts`, not a new private file, unless
it's a genuinely separate concern or pushes the file over ~300 lines.

## Data & persistence
Owns tables: `messages`, `messages_fts`, `attachments`. All SQL lives in `messages.data.ts` — the
single data entry point. Full-text search engine plumbing (`buildLikePattern`, `buildMatchPredicate`,
`buildSnippet`, `groupSearchResults`, `searchChatContent`, the one-shot FTS-degradation flag) is
private to `messages.search.data.ts`; only `messages.data.ts` imports it.

## IPC surface
Registered by `ipc/messages.ts` (`messages:*`) and `ipc/files.ts` (`files:*`, for attachments).
`session:search` (in `ipc/sessions.ts`) also calls this module's `searchSessionsByContent` directly
— a cross-module IPC call, not a channel this module owns.

## Invariants / business rules
- `messages_fts` indexes only `user`/`assistant` rows — `system` markers (e.g. "⏹ Generation
  stopped") are never inserted into the shadow table.
- `messages_fts` has no FK to `messages`, so `deleteMessagesFrom`/`deleteFtsForSession` delete the
  FTS rows explicitly (no FK cascade covers the shadow table).
- FTS search degrades to `LIKE` for queries under 3 characters (trigram tokenizer needs 3+), and
  degrades permanently (for the process's life) the first time an FTS query throws at runtime —
  `resetFtsBrokenForTests()` is the only way to un-stick it, and only exists for tests.
- `getFirstExchangeText`/`getFirstExchangeTextBatch` order by `created_at ASC`, messages-table-only
  — this exact shape matters because `classification/`'s not-yet-migrated call sites rely on it.
- `copyMessageWithFts`/`copyAttachmentsForMessage` are structural `INSERT ... SELECT ... WHERE id = ?`
  copies (preserve the source row's every column, including `created_at`/`model`/`tool_calls`) —
  never reimplement a fork path with `addMessage`/`addAttachment`, which hardcode `created_at: Date.now()`
  and (for attachments) write only 6 of 8 columns.

## Known gotchas
- `addMessage`/`getMessages`/etc. still get called with namespace imports from a few test-fixture
  call sites that predate this module (e.g. `db/db.test.ts`'s remaining `categories` describe,
  `classification/*.test.ts`) — don't be surprised to see `messages.data.js` imported directly by
  those test files for fixtures; that's expected until those modules' own phases land, not a
  violation of the entry-point rule (test fixtures, not production code).

## Cross-module dependencies
- Calls into: nothing outside `messages/`.
- Called by: `ipc/messages.ts`, `ipc/files.ts`, `ipc/sessions.ts` (`searchSessionsByContent`),
  `sessions/sessions.ts` (`deleteFtsForSession`, `getMessageIdsFromAnchor`, `copyMessageWithFts`,
  `copyAttachmentsForMessage`), `sessions/sessions.category.ts` (`getFirstExchangeText`).
  `classification/`'s raw-SQL call sites will switch to this module's `getFirstExchangeText(Batch)`
  in classification's own cleanup phase — not yet done.
- Exceptions to "logic-to-logic only": none (this module doesn't call anyone, and no one reaches
  into its private `messages.search.data.ts`).

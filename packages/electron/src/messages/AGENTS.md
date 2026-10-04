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
  user message + first assistant reply. Added for `classification/`'s future use (consolidates four
  near-duplicate implementations that existed there before this reorg) — not yet wired up; `classification/`
  still has its own old copies until its own cleanup phase lands.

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
- `messages_fts` has no FK to `messages`, so `deleteMessagesFrom` deletes the FTS rows first,
  inside the same explicit `BEGIN`/`COMMIT` (the `node:sqlite` test shim has no `.transaction()`).
- FTS search degrades to `LIKE` for queries under 3 characters (trigram tokenizer needs 3+), and
  degrades permanently (for the process's life) the first time an FTS query throws at runtime —
  `resetFtsBrokenForTests()` is the only way to un-stick it, and only exists for tests.
- `getFirstExchangeText`/`getFirstExchangeTextBatch` order by `created_at ASC`, messages-table-only
  — this exact shape matters because `classification/`'s not-yet-migrated call sites rely on it.

## Known gotchas
- `addAttachment`/`getMessages`/etc. still get called with `db.*`-style namespace imports from a
  few call sites that predate this module (e.g. `sessions.test.ts`'s fixtures still live in
  `db.test.ts` until sessions' own reorg phase) — don't be surprised to see `messages.data.js`
  imported directly by `db/db.test.ts` and `classification/*.test.ts` for test fixtures; that's
  expected until those modules' own phases land, not a violation of the entry-point rule (test
  fixtures, not production code, and `db.test.ts` isn't itself a "module" this rule governs).

## Cross-module dependencies
- Calls into: nothing outside `messages/` yet.
- Called by: `ipc/messages.ts`, `ipc/files.ts`, `ipc/sessions.ts` (`searchSessionsByContent` only).
  `classification/`'s raw-SQL call sites will switch to this module's `getFirstExchangeText(Batch)`
  in classification's own cleanup phase — not yet done.
- Exceptions to "logic-to-logic only": none yet (this module doesn't call anyone, and no one reaches
  into its private `messages.search.data.ts`).

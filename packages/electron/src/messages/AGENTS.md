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
- `addAttachmentFromFile(messageId, fileData)` — the `files:addAttachment` orchestration: resolves
  the stored MIME via `mimeFromFilename` (never trusts the renderer's `File.type` guess), assigns
  the id, and trims the result to the `AttachmentMeta` shape the renderer needs.
- `MESSAGE_EVENTS`, `MESSAGE_FILE_EVENTS`, `MESSAGE_SESSION_EVENTS` — this module's IPC
  channel/handler pairs, all registered by `ipc/ipc.registry.ts`'s `registerAllHandlers`
  (see "IPC surface" below). Each entry points at a private
  `<fn>Channel` wrapper (e.g. `getMessagesChannel`), not the real function directly — the wrapper
  restores the exact `Failed to X: ${error}` user-facing context the old `ipc/*.ts` handlers added
  in a try/catch, kept separate so a direct/internal caller still sees the plain error. The
  WRITE-channel wrappers (`addMessageChannel`, `deleteMessagesFromChannel`,
  `addAttachmentFromFileChannel`) additionally emit the session-scoped
  `notifyChanged('messages', sessionId)` broadcast AFTER the write commits (see
  "Invariants / business rules" → broadcast).
- `searchSessionsByContent(rawQuery)` — full-text search across all sessions, backing `session:search`.
- `getFirstExchangeText(sessionId)` / `getFirstExchangeTextBatch(sessionIds)` — a session's first
  user message + first assistant reply. Used by `sessions/sessions.category.ts`'s
  `moveSessionToCategory`; `classification/`'s own (not yet migrated) call sites still have their
  own duplicate copies of this query until classification's cleanup phase.
- `deleteFtsForSession(sessionId)`, `getMessageIdsFromAnchor(sessionId, anchorRowId, mode)`,
  `copyMessageWithFts(oldId, newSessionId, newId, role)`, `copyAttachmentsForMessage(oldId, newId)`
  — transaction-naive primitives used only by `sessions/sessions.ts`'s `deleteSession`/`forkSession`,
  which compose them inside their own transaction.

`messages.ts` directly implements `addAttachmentFromFile` (the `files:addAttachment` orchestration
moved here from `ipc/` — see below) plus the two `*_EVENTS` exports; everything else is a straight
re-export from `messages.data.ts`. A further business rule (e.g. validation, a retention policy)
goes directly in `messages.ts` too, not a new private file, unless it's a genuinely separate concern
or pushes the file over ~300 lines.

**Export note:** `addAttachmentFromFile` is exported as the `files:addAttachment` IPC-handler
surface (the channel is registered via the private `addAttachmentFromFileChannel` wrapper) and is
imported directly by `messages.test.ts` — it must stay exported.

## Data & persistence
Owns tables: `messages`, `messages_fts`, `attachments`. All SQL lives in `messages.data.ts` — the
single data entry point. Full-text search engine plumbing (`buildLikePattern`, `buildMatchPredicate`,
`buildSnippet`, `groupSearchResults`, `searchChatContent`, the one-shot FTS-degradation flag) is
private to `messages.search.data.ts`; only `messages.data.ts` imports it.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring. Every channel this app
has is registered from one place, `ipc/ipc.registry.ts`'s `registerAllHandlers` (see its own doc
comment for the private per-concern breakdown). It registers this module's own `MESSAGE_EVENTS`
(`messages:*`), `files/files.ts`'s `FILE_EVENTS` plus this module's `MESSAGE_FILE_EVENTS`
(`files:addAttachment`/`files:getFile` — real implementer is this module, not `files/`, because
they need message/attachment persistence, not the MCP-aware prepare pipeline), and this module's
`MESSAGE_SESSION_EVENTS` (`session:search` — a cross-module IPC channel this module implements but
doesn't own the prefix for).

## Invariants / business rules
- **Write channels broadcast after commit.** `messages:add`, `messages:deleteFrom` and
  `files:addAttachment` emit `notifier.notifyChanged('messages', sessionId)` (through the
  `notify/notify.ts` leaf)
  synchronously, after the write succeeds — the renderer's `useMessages` TanStack Query
  (`['messages', sessionId]`) refreshes on that broadcast; there is no renderer-side list mirror
  to patch. `files:addAttachment` must broadcast even though it writes an attachment row, not a
  message row — the metadata is joined on the `getMessages` read, so the session's cached list is
  stale without it (the sessionId is resolved via `getSessionIdForMessage`). Any new channel that
  mutates `messages`/`attachments` rows needs the same post-commit broadcast.
- `messages_fts` indexes only `user`/`assistant` rows — `system` markers (e.g. "⏹ Generation
  stopped") are never inserted into the shadow table.
- `messages_fts` has no FK to `messages`, so `deleteMessagesFrom`/`deleteFtsForSession` delete the
  FTS rows explicitly (no FK cascade covers the shadow table).
- FTS search degrades to `LIKE` for queries under 3 characters (trigram tokenizer needs 3+); the
  first time an FTS query throws at runtime it degrades for the process's life by design — there
  is deliberately no runtime reset (the DB is a process-wide singleton, so a reset could never
  fire, and the LIKE fallback covers every FTS5 throw). `resetFtsBrokenForTests()` is the only
  reset and exists only for tests.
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
- Calls into: `notify/notify.ts`'s `notifier.notifyChanged` (the `notify/` leaf — the
  `data:changed` broadcast after write commits; the same import every other business module has);
  nothing else.
- Called by: `ipc/ipc.registry.ts` (all three event arrays above, plus `searchSessionsByContent`),
  `sessions/sessions.ts` (`deleteFtsForSession`, `getMessageIdsFromAnchor`, `copyMessageWithFts`,
  `copyAttachmentsForMessage`), `sessions/sessions.category.ts` (`getFirstExchangeText`).
  `classification/`'s raw-SQL call sites will switch to this module's `getFirstExchangeText(Batch)`
  in classification's own cleanup phase — not yet done.
- Exceptions to "logic-to-logic only": none (this module doesn't call anyone, and no one reaches
  into its private `messages.search.data.ts`).

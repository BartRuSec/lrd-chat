# files module

Purpose: deciding what the model should be given for an attachment (cached extracted text, a
detected MCP tool's extraction, or just a local path), plus the plain filesystem I/O around
tool-produced artifacts (Save As, reading a produced file back).

## Public API (from `files.ts` — the single entry point; never import
## `files.io.ts` / `files.mime.ts` directly, even though you can see them here)
- `prepareAttachments(ids, req)` — for each attachment id: cached extraction, then a text-like
  MIME short-circuit, then an auto-detected MCP tool's extraction, then a bare local path as the
  last resort. Never throws — a per-attachment failure becomes `error` on that one result
  (`Promise.allSettled`, so one hung/failing attachment can't block the others).
- `isTextLikeMime(mimeType)` — whether a MIME type's bytes are already usable as text, without
  needing MCP tool extraction. Moved out of the `mcp/` module early in the backend reorg (it had
  nothing to do with MCP).
- `saveArtifact(filePath, suggestedName)` — Save As dialog, then copies a tool-produced file to
  the chosen path; the original is left where the tool wrote it.
- `saveTextFile(contents, suggestedName)` — Save As dialog, then writes in-memory text content
  (no existing source file, unlike `saveArtifact`).
- `readArtifact(filePath)` — reads a produced file back (capped at `ATTACHMENT_ARTIFACT_MAX_BYTES`)
  so it can be attached to the conversation.
- `FILE_EVENTS` — this module's own IPC channel/handler pairs, registered by `ipc/ipc.registry.ts`
  (see "IPC surface" below).

`files.ts` directly implements `prepareAttachments` (this module's primary job — the MCP-aware
attachment decision tree) and its private `prepareOne` helper; `files.io.ts` is a genuinely
separate concern (plain Node `fs`/Electron `dialog` I/O, no MCP awareness) and is re-exported,
not implemented inline.

## Data & persistence
None — table-less module. Attachment rows belong to `messages/` (FK cascades from `messages`);
this module calls `messages/messages.js`'s `getAttachmentForPrepare`/`setAttachmentExtraction` for
attachment-row-shaped data (logic-to-logic, not an exception).

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring, registered from one
place: `ipc/ipc.registry.ts`'s `registerAllHandlers` registers this module's own `FILE_EVENTS`
(`files:prepare`/`files:saveArtifact`/`files:saveTextFile`/`files:readArtifact`) plus
`messages/messages.ts`'s `MESSAGE_FILE_EVENTS` (`files:addAttachment`/`files:getFile` — real
implementer is `messages/`, just grouped under this channel prefix).

## Invariants / business rules
- `prepareOne`'s decision order is load-bearing: (1) cached extraction always wins, never
  re-running a tool call for a turn being resent as history; (2) a text-like MIME short-circuits
  before any tool detection — the bytes already are the text; (3) an auto-detected MCP tool only
  runs if (1) and (2) didn't already answer; (4) a bare local path is the last resort. Reordering
  this changes behavior (e.g. a text file would otherwise still trigger tool detection).
- A successful tool extraction still carries `localPath` (when `exposeLocalPaths`) — without it the
  model invents a path (e.g. `/home/user/x.pdf`) when it later calls a tool on the file, such as
  after the extracted text was truncated.
- `allowAttachments` is the only per-server opt-out; tool detection itself is automatic
  (`mcp/mcp.js`'s `detectTools`/`selectHandler`).
- `saveArtifact`/`readArtifact` validate their path for input hygiene only — non-empty string,
  absolute, and (reads) `stat().isFile()`. File locations are intentionally unrestricted, no
  directory allowlist: this is a local multi-OS desktop app, and the user may attach a file from
  any folder via dialog or drag-and-drop.

## Known gotchas
- `files.io.ts` imports `dialog` from `electron` directly — a business module reaching into an
  Electron API is already established precedent (`db/db.ts`'s `app.getPath`,
  `embeddings/embeddings.local.ts`'s `app`), not unique to this module.

## Cross-module dependencies
- Calls into: `messages/messages.js` (`getAttachmentForPrepare`, `setAttachmentExtraction`),
  `mcp/mcp.js` (`mcpManager`, `detectTools`, `selectHandler`, `resolveAttachmentPath`).
- Called by: `ipc/ipc.registry.ts` (`files:prepare`, `files:saveArtifact`, `files:saveTextFile`,
  `files:readArtifact`).
- Exceptions to "logic-to-logic only": none.

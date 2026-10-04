# files module

**Partial — this module is only started.** It exists today only because `isTextLikeMime` was
found to be misplaced in `mcp/` while working on an unrelated phase of the backend reorg, and got
moved out immediately rather than left in the wrong place until `files/`'s own phase. The rest of
this module's planned content — `prepareOne`/`prepareAttachments` directly in `files.ts`, and
`files.io.ts` for `saveArtifact`/`saveTextFile`/`readArtifact` — still lives in `ipc/files.ts` and
moves here in a later phase. Update this file properly (purpose, full public API, data ownership —
there is none, invariants) once that phase lands; don't treat the stub below as the real spec.

## Public API (from `files.ts` — the single entry point)
- `isTextLikeMime(mimeType)` — whether a MIME type's bytes are already usable as text, without
  needing MCP tool extraction. Moved from `mcp/mcp.mimeKind.ts` (it had nothing to do with MCP).

## Data & persistence
None — table-less module (attachment rows belong to `messages/`, once that module exists).

## IPC surface
Not yet — `ipc/files.ts` still owns `files:*` channel registration and calls this module only for
`isTextLikeMime`; the rest of its logic hasn't moved here yet.

## Cross-module dependencies
- Calls into: nothing yet.
- Called by: `ipc/files.ts` (`isTextLikeMime`, for the attachment pipeline's MIME check).
- Exceptions to "logic-to-logic only": none.

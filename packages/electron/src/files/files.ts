/**
 * Entry point — the only file outside `files/` anything may import for
 * files logic. Currently a minimal manifest: `isTextLikeMime` moved here
 * early (out of `mcp/`, which had no real claim to it) while this module
 * still otherwise only exists on paper. The rest of `files/`'s planned
 * content — `prepareOne`/`prepareAttachments` directly in this file, and
 * `files.io.ts` for `saveArtifact`/`saveTextFile`/`readArtifact` — moves in
 * from `ipc/files.ts` in a later phase of the backend reorg; see the plan.
 */
export { isTextLikeMime } from './files.mimeKind.js';

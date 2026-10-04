/**
 * Entry point — the only file outside `mcp/` anything may import for MCP
 * logic. Pure re-export manifest: `mcp/` is a bundle of distinct runtime
 * concerns (live connections, capability detection, artifacts, workspace
 * hygiene), not one primary operation with incidental helpers, so there is
 * no content of its own here — see `mcp/AGENTS.md`.
 */
export { mcpManager } from './mcp.manager.js';
export { detectTools, selectHandler } from './mcp.capabilities.js';
export { resolveAttachmentPath, sweepWorkspace, sweepStaleWorkspaces } from './mcp.workspace.js';
export { isTextLikeMime } from './mcp.mimeKind.js';
export { outputCandidates, snapshotCandidates, detectProducedArtifacts } from './mcp.artifacts.js';

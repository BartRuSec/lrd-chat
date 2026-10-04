# mcp module

Purpose: owns the MCP (Model Context Protocol) runtime — connecting to configured servers,
discovering and calling their tools — plus persisted server configuration (the `mcp_servers`
table) and the small capability-detection/artifact/workspace-hygiene helpers the agentic loop
and the attachment pipeline need.

## Public API (from `mcp.ts` — the single entry point; never import a
## `mcp.<subconcern>.ts` file directly, even though you can see them here)
- `mcpManager` — the `McpManager` singleton: `connect`/`disconnect`/`disconnectAll`, `callTool`,
  `getLlmToolsBundle` (tools for the agentic loop), `getToolCallLimits`, `getStatuses`,
  `getServerSummaries`, `resolveQualifiedName`.
- `detectTools`, `selectHandler` — given a connected server's tools, find the ones that take a
  file path and pick the best handler for a given file.
- `resolveAttachmentPath` — the real on-disk path for an attachment (or a materialized fallback).
- `sweepWorkspace`, `sweepStaleWorkspaces` — clear this run's / stale prior runs' scratch files.
- `outputCandidates`, `snapshotCandidates`, `detectProducedArtifacts` — notice a file a tool call
  produced, from the arguments the model passed.

`mcp.ts` itself has no implementation of its own — `mcp/` bundles several genuinely distinct
runtime concerns (connections, capability detection, artifacts, workspace hygiene) rather than
one primary operation with incidental helpers, so a pure re-export manifest is the honest shape
here, not a gap.

`isTextLikeMime` (MIME classification) used to live here (`mcp.mimeKind.ts`) but had nothing to
do with MCP — it was only ever used by the attachment pipeline. It moved to `files/files.mimeKind.ts`,
re-exported from `files/files.ts`; do not add it back here.

## Data & persistence
Owns table: `mcp_servers`. All SQL lives in `mcp.data.ts` — the single data entry point (CRUD:
`addMcpServer`/`updateMcpServer`/`deleteMcpServer`/`getAllMcpServers`/`getMcpServer`/
`setMcpServerEnabled`). `normalizeMaxToolCalls`/`buildConfigJson` are internal serialization
helpers used only by this file's own CRUD — they are not re-exported through `mcp.ts`'s logic
manifest and nothing outside `mcp.data.ts` should import them.

## IPC surface
Registered by `ipc/mcp.ts` (`mcp:*` channels — CRUD via `mcp.data.ts`, connect/disconnect via
`mcp.ts`'s `mcpManager`). The agentic tool-calling loop itself lives in `ai/` (not yet
reorganized) and calls `mcpManager`/`outputCandidates`/`snapshotCandidates`/
`detectProducedArtifacts` directly — once `ai/` is reorganized, those calls go through
`ai/ai.mcpToolSet.ts`, still importing only from this module's `mcp.ts`.

## Invariants / business rules
- Stdio transports are spawned with an augmented `PATH` (`mcp.shellEnv.ts`'s `getAugmentedPath`):
  process `PATH` first, then the user's real login-shell `PATH` (cached, in-flight-deduped probe),
  then static fallback dirs. This fixes a Dock/Spotlight-launched Electron having a minimal `PATH`
  that can't find a bare command like `mcp-wrapper`.
- `connect()` never throws — failures become `status: 'error'`, surfaced via `getStatuses()`.
- `mcp.manager.ts` has its **own**, deliberately separate `maxToolCalls` normalization guard — do
  not deduplicate it against `mcp.data.ts`'s `normalizeMaxToolCalls`. The two serve different
  layers (live runtime default vs. persisted-value shaping) and were kept apart on purpose.
- A qualified tool name (`sanitizedServerName__toolName`) is re-derived per call via
  `resolveQualifiedName`, never cached — the server's display name is mutable, so a stored
  qualified name would silently stop resolving after a rename.

## Known gotchas
- `mcp.manager.ts` is 340 lines — over the plan's ~300 budget by about 13%, judged not
  *significant* enough to force a split; left as one file. An optional future split (connection
  lifecycle vs. tool-routing vs. call-limit tracking) is available if it grows further.
- `mcp.manager.internals.ts` bundles three small, conceptually unrelated helpers
  (`describeMcpConnectError`, `withTimeout`, `formatToolResult`) that exist only because
  `mcp.manager.ts` is already at budget — they share nothing except "small and used only by the
  manager." Don't read the filename as implying a real shared concept, and don't add an unrelated
  fourth helper there just because the file already exists — a genuinely new concern still gets
  its own file.
- `mcp.mimeKind.ts` is gone from this module (see above) — don't recreate it here if you see code
  needing MIME classification; it belongs in `files/`.

## Cross-module dependencies
- Calls into: nothing outside `mcp/`.
- Called by: `ipc/mcp.ts` (CRUD + connect/disconnect), `files/files.ts` (capability detection +
  workspace, for the attachment pipeline — MIME classification is `files/`'s own now), `ipc/ai.ts`
  / `ipc/mcpToolSet.ts` (the agentic loop's tool bridge), `main.ts` (startup/shutdown:
  `mcpManager`, `sweepWorkspace`, `sweepStaleWorkspaces`) — all through `mcp.ts`/`mcp.data.ts`,
  never a private sub-file directly.
- Exceptions to "logic-to-logic only": none.

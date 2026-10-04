# mcp module

Purpose: owns the MCP (Model Context Protocol) runtime — connecting to configured servers,
discovering and calling their tools, and the small file/workspace/capability-detection helpers
the agentic loop and the attachment pipeline need. Server-config persistence (the `mcp_servers`
table) is added in a later phase of the backend reorg — see `mcp.data.ts` once it exists.

## Public API (from `mcp.ts` — the single entry point; never import a
## `mcp.<subconcern>.ts` file directly, even though you can see them here)
- `mcpManager` — the `McpManager` singleton: `connect`/`disconnect`/`disconnectAll`, `callTool`,
  `getLlmToolsBundle` (tools for the agentic loop), `getToolCallLimits`, `getStatuses`,
  `getServerSummaries`, `resolveQualifiedName`.
- `detectTools`, `selectHandler` — given a connected server's tools, find the ones that take a
  file path and pick the best handler for a given file.
- `resolveAttachmentPath` — the real on-disk path for an attachment (or a materialized fallback).
- `sweepWorkspace`, `sweepStaleWorkspaces` — clear this run's / stale prior runs' scratch files.
- `isTextLikeMime` — whether a MIME type's bytes are already usable as text.
- `outputCandidates`, `snapshotCandidates`, `detectProducedArtifacts` — notice a file a tool call
  produced, from the arguments the model passed.

`mcp.ts` itself has no implementation of its own — `mcp/` bundles several genuinely distinct
runtime concerns (connections, capability detection, artifacts, workspace hygiene) rather than
one primary operation with incidental helpers, so a pure re-export manifest is the honest shape
here, not a gap.

## Data & persistence
None yet. A later phase adds `mcp.data.ts` (the `mcp_servers` table, moved out of `db/db.ts`) as
this module's persistence entry point.

## IPC surface
Registered by `ipc/mcp.ts` (`mcp:*` channels — CRUD once `mcp.data.ts` lands, plus `connect`/
`disconnect`). The agentic tool-calling loop itself lives in `ai/` (not yet reorganized) and
calls `mcpManager`/`outputCandidates`/`snapshotCandidates`/`detectProducedArtifacts` directly —
once `ai/` is reorganized, those calls go through `ai/ai.mcpToolSet.ts`, still importing only
from this module's `mcp.ts`.

## Invariants / business rules
- Stdio transports are spawned with an augmented `PATH` (`mcp.shellEnv.ts`'s `getAugmentedPath`):
  process `PATH` first, then the user's real login-shell `PATH` (cached, in-flight-deduped probe),
  then static fallback dirs. This fixes a Dock/Spotlight-launched Electron having a minimal `PATH`
  that can't find a bare command like `mcp-wrapper`.
- `connect()` never throws — failures become `status: 'error'`, surfaced via `getStatuses()`.
- `mcp.manager.ts` has its **own**, deliberately separate `maxToolCalls` normalization guard —
  do not deduplicate it against the (future) `mcp.data.ts`'s config-shaping helpers. The two
  serve different layers (live runtime default vs. persisted-value shaping) and were kept apart
  on purpose.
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
- `mcp.mimeKind.ts` stayed separate from the internals merge above specifically because it's
  public (re-exported through `mcp.ts` for `files/`) and about a different thing (MIME
  classification, not manager mechanics) — don't fold it in later for "consistency" with the
  internals file.

## Cross-module dependencies
- Calls into: nothing outside `mcp/` yet.
- Called by: `ipc/mcp.ts` (CRUD + connect/disconnect), `ipc/files.ts` (capability detection +
  workspace + MIME, for the attachment pipeline), `ipc/ai.ts` / `ipc/mcpToolSet.ts` (the agentic
  loop's tool bridge), `main.ts` (startup/shutdown: `mcpManager`, `sweepWorkspace`,
  `sweepStaleWorkspaces`) — all through `mcp.ts`, never a private sub-file directly.
- Exceptions to "logic-to-logic only": none.

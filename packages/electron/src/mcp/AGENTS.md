# mcp module

Purpose: owns the MCP (Model Context Protocol) runtime — connecting to configured servers,
discovering and calling their tools — plus persisted server configuration (the settings store's
`mcpServers` field — see Data & persistence below) and the small capability-detection/artifact/
workspace-hygiene helpers the agentic loop and the attachment pipeline need.

## Public API (from `mcp.ts` — the single entry point; never import a
## `mcp.<subconcern>.ts` file directly, even though you can see them here)
- `mcpManager` — the `McpManager` singleton: `connect`/`disconnect`/`disconnectAll`,
  `remove(id)` (the delete path — disconnects AND drops the entry, so a deleted
  server leaves no stale status/summary; `deleteServer` calls it),
  `callTool(qualifiedName, args, signal?)` (the optional caller `AbortSignal` is threaded into
  the SDK request options — see Invariants), `getLlmToolsBundle` (tools for the agentic loop),
  `getToolCallLimits`, `getStatuses`, `getServerSummaries`, `resolveQualifiedName`.
- `MCP_TOOL_CALL_ABORTED` — the recognisable marker string `callTool` RESOLVES with (never
  throws) when the caller's signal aborts the in-flight request.
- `detectTools`, `selectHandler` — given a connected server's tools, find the ones that take a
  file path and pick the best handler for a given file.
- `resolveAttachmentPath` — the real on-disk path for an attachment (or a materialized fallback).
- `sweepWorkspace`, `sweepStaleWorkspaces` — clear this run's / stale prior runs' scratch files.
- `outputCandidates`, `snapshotCandidates`, `detectProducedArtifacts` — notice a file a tool call
  produced, from the arguments the model passed.
- `listServers()`, `addServer(input)`, `importServers(contents)`, `updateServer(id, input)`,
  `deleteServer(id)`, `setServerEnabled(id, enabled)`, `getServerStatuses()`,
  `connectServer(id)`, `exportServersJson()` — the `mcp:*` IPC orchestration, moved here from
  `ipc/`. Each combines
  `@lrd-chat/shared/mcpValidation`'s input validation, `mcp.data.ts`'s persistence, and `mcpManager`'s
  connect/disconnect, and each keeps the exact `Failed to X: ${error}` user-facing wrapping the
  IPC layer used to add, folded directly into the function body — `mcp.data.ts`/`mcpManager` don't
  throw messages specific enough to show the user for every failure mode on their own. (Every
  other migrated module restores this same wrapping too, but as a separate `*Channel` function
  next to the real one, since their real functions have other internal callers that must keep
  seeing the plain, unwrapped error — see e.g. `categories/AGENTS.md`. `mcp.ts`'s orchestration
  functions have no internal callers besides the IPC layer, so wrapping them directly is safe.)
  `addServer`/`updateServer` additionally guard against a non-object top-level input
  (`isServerInputObject` — F3.4) before the field-level `validateMcpServerInput` runs.
  Server-returning handlers (`listServers`/`addServer`/`updateServer`/`importServers`) return
  `McpServerView` (apiKey stripped, `hasApiKey` boolean added) — the key never crosses IPC.
  `exportServersJson()` runs `serializeAllServersJson` in the main process so the export
  file includes keys without ever sending them to the renderer.
- `MCP_EVENTS` — this module's own IPC channel/handler pairs, registered by `ipc/ipc.registry.ts`.

`mcp.ts` now holds this real orchestration content directly (it was a pure re-export manifest
before — `mcp/` still bundles several genuinely distinct runtime concerns underneath it, which is
why the connections/capability-detection/artifacts/workspace-hygiene pieces stay private siblings,
just re-exported through here same as before).

**Export note:** `listServers`/`deleteServer`/`setServerEnabled`/`getServerStatuses` (and the
other CRUD orchestration) are exported as the `mcp:*` IPC-handler surface — `MCP_EVENTS` registers
them directly as channel handlers and `mcp.test.ts` imports them — so they must stay exported.

`isTextLikeMime` (MIME classification) used to live here (`mcp.mimeKind.ts`) but had nothing to
do with MCP — it was only ever used by the attachment pipeline. It moved to `files/files.mime.ts`,
re-exported from `files/files.ts`; do not add it back here.

## Data & persistence
Owns the settings store's `mcpServers` field (`<userData>/settings.json` — the old SQLite
`mcp_servers` table was dropped in migration 0007; there was no data migration, pre-release).
CRUD lives in `mcp.data.ts` — the single data entry point (`addMcpServer`/`updateMcpServer`/
`deleteMcpServer`/`getAllMcpServers`/`getMcpServer`/`setMcpServerEnabled`) — composed on top of
`settings.data.ts`'s two named field accessors `readStoredMcpServers`/`writeStoredMcpServers`;
this module never sees the raw store (and `getStore` is private to `settings.data.ts` — any
other module wanting a non-AppSettings field in that file has to get an explicit, named
accessor there). `normalizeMaxToolCalls`/`toStored` are internal shaping helpers used only by
this file's own CRUD — they are not re-exported through `mcp.ts`'s logic manifest and nothing
outside `mcp.data.ts` should import them.

Import/export: the GUI's Export button calls `mcp:export` (main-side `exportServersJson()`
serializes via `serializeAllServersJson` and returns the JSON string) and then saves through
`files:saveTextFile` — the renderer never holds the API keys during export. Import opens through
`files:openTextFile` (files module) and hands the file contents to `importServers` (`mcp:import`) —
which parses with the shared `parseAllServersJson` (accepts the export document AND
`claude_desktop_config.json` / Claude Code MCP configs), validates each entry with
`@lrd-chat/shared/mcpValidation`, and persists all-or-
nothing — INCLUDING a mid-import persistence failure, which rolls back every entry the import
already wrote (and no connects start until the whole document is persisted; see Invariants).
Imported servers come in ENABLED with fire-and-forget connects (like `addServer`);
`enabled` is never read from the document (the shared parser's invariant — portable config
never toggles connection state); name collisions against existing servers get deterministic
suffixes (`"name"`, `"name (2)"`, ... — the export's own rule).

## IPC surface
`ipc/` is a dumb registration loop (`ipc/ipc.registry.ts`'s `registerEvents`) — it owns no
business logic, only wiring, registered from one place: `ipc/ipc.registry.ts`'s
`registerAllHandlers` registers this module's own `MCP_EVENTS` (`mcp:*` channels — CRUD via
`mcp.data.ts`, connect/disconnect via `mcp.ts`'s `mcpManager`, all now orchestrated directly in
`mcp.ts`). The agentic tool-calling loop lives in `ai/` —
`ai/ai.mcp.tools.ts` calls `mcpManager`/`outputCandidates`/`snapshotCandidates`/
`detectProducedArtifacts`, all through this module's single `mcp.ts` entry, never a private
sub-file directly.

## Invariants / business rules
- **API keys never cross IPC.** Server-returning handlers return `McpServerView` (apiKey
  stripped, replaced by `hasApiKey: boolean`). The renderer shows "A key is already set"
  in the form but never the key itself. Export runs in the main process (`mcp:export`) so
  the serialized JSON (which includes keys) goes straight to the save dialog without
  passing through renderer state.
- **Stdio env is a minimal allowlist, not a process.env copy.** The spawn environment
  passes only: `HOME`, `LANG`, all `LC_*`-prefixed keys, `HTTP_PROXY`, `HTTPS_PROXY`,
  `NO_PROXY`, `no_proxy`, plus the augmented `PATH`. Per-server `config.env` is merged
  last (server values win). This prevents tokens/secrets in the Electron process env
  from leaking into MCP server child processes.
- Stdio transports are spawned with an augmented `PATH` (`mcp.shell.ts`'s `getAugmentedPath`):
  process `PATH` first, then the user's real login-shell `PATH` (cached, in-flight-deduped probe),
  then static fallback dirs. This fixes a Dock/Spotlight-launched Electron having a minimal `PATH`
  that can't find a bare command like `mcp-wrapper`.
- `connect()` never throws — failures become `status: 'error'`, surfaced via `getStatuses()`.
- Concurrent `connect()` calls for the same id never clobber each other: every connect (and
  every `disconnect`/`remove`) bumps a per-id generation counter, and a settling connect
  applies its status + client ONLY while it still owns the latest generation — a stale attempt
  (superseded by a newer connect, or disconnected/removed out from under) is discarded and the
  client it produced is closed. This is what makes `disconnect()` during an in-flight connect
  race-free: the in-flight connect settles stale, closes its own client, and can never re-mark
  the entry `connected`.
- A reconnect closes the previous client before swapping in the new one (and a FAILED
  reconnect drops the previous client along with marking the entry `error`) — an orphaned
  stdio child must never survive a connect/disconnect/delete.
- `remove(id)` = disconnect + `servers.delete(id)`; the broadcast is the caller's job
  (`deleteServer` in `mcp.ts` already `notifyChanged('mcp')`s). The per-id generation counters
  are never deleted — deleting one would let an old, still-settling attempt match a fresh
  counter.
- `importServers` is all-or-nothing end to end: parse + validate before ANY persistence, and a
  mid-import persistence failure rolls back every entry the import already wrote (connects
  only start once the WHOLE document is persisted).
- `mcp.manager.ts` has its **own**, deliberately separate `maxToolCalls` normalization guard — do
  not deduplicate it against `mcp.data.ts`'s `normalizeMaxToolCalls`. The two serve different
  layers (live runtime default vs. persisted-value shaping) and were kept apart on purpose.
- A qualified tool name (`sanitizedServerName__toolName`) is re-derived per call via
  `resolveQualifiedName`, never cached — the server's display name is mutable, so a stored
  qualified name would silently stop resolving after a rename.
- `callTool` threads its optional caller `AbortSignal` into the SDK request options — it is the
  SDK that cancels the underlying request on abort, not just a local timer. The
  `MCP_TOOL_CALL_TIMEOUT` timer stays a second, independent abort source for signal-less calls
  and must not replace the signal. An ABORTED call resolves with `MCP_TOOL_CALL_ABORTED`
  (never throws) so the agentic loop's Stop path can drop it quietly — an abort must never
  surface as an error toast; unknown-tool / not-connected / timeout failures still throw.

## Known gotchas
- `mcp.manager.ts` is ~480 lines — over the plan's ~300 budget by about 60% (the abort-
  propagation feature in `callTool` and the connect generation-token/`remove` lifecycle grew
  it), judged not *significant* enough to force a
  split; left as one file. An optional future split (connection lifecycle vs. tool-routing vs.
  call-limit tracking) is available if it grows further.
- `mcp.manager.internals.ts` bundles three small, conceptually unrelated helpers
  (`describeMcpConnectError`, `withTimeout`, `formatToolResult`) that exist only because
  `mcp.manager.ts` is already at budget — they share nothing except "small and used only by the
  manager." Don't read the filename as implying a real shared concept, and don't add an unrelated
  fourth helper there just because the file already exists — a genuinely new concern still gets
  its own file.
- `mcp.mimeKind.ts` is gone from this module (see above) — don't recreate it here if you see code
  needing MIME classification; it belongs in `files/`.

## Cross-module dependencies
- Calls into: `settings/settings.data.ts` (the `mcpServers` field accessors — the ONLY
  storage dependency of this module).
- Called by: `ipc/ipc.registry.ts` (CRUD + connect/disconnect), `files/files.ts` (capability detection +
  workspace, for the attachment pipeline — MIME classification is `files/`'s own now), `ai/ai.ts`
  / `ai/ai.mcp.tools.ts` (the agentic loop's tool bridge), `main.ts` (startup/shutdown:
  `mcpManager`, `sweepWorkspace`, `sweepStaleWorkspaces`) — all through `mcp.ts`/`mcp.data.ts`,
  never a private sub-file directly.
- Exceptions to "logic-to-logic only": none.

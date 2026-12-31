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
  `deleteServer(id)`, `reorderServers(orderedIds)`, `setServerEnabled(id, enabled)`, `getServerStatuses()`,
  `connectServer(id)`, `exportServersJson()` — the `mcp:*` IPC orchestration, moved here from
  `ipc/`. Each combines
  `@lrd-chat/shared/mcpValidation`'s input validation, `mcp.data.ts`'s persistence, and `mcpManager`'s
  connect/disconnect, and each gets its user-facing `Failed to X: <message>` from the `errorContext` on its `MCP_EVENTS`
  entry (applied by the registry's `wrapIpc`, which also logs the original error). Exceptions that
  OWN their full error text and declare no `errorContext`: `addServer`/`updateServer` (an
  `Invalid MCP server config: …` validation error is deliberately not prefixed) and `importServers`
  (rolls back its partial writes, then throws `Failed to import MCP servers: …` itself).
  `addServer`/`updateServer` additionally guard against a non-object top-level input
  (`isServerInputObject` — F3.4) before the field-level `validateMcpServerInput` runs.
  Server-returning handlers (`listServers`/`addServer`/`updateServer`/`importServers`) return
  `McpServerView` (= the full `McpServer`, `apiKey` included — it is edited like any other field).
  HTTP servers also carry `apiKeyExpression` (`${env:NAME}` / `${file:path}`, plain text, wins over `apiKey`,
  resolved by `secrets/`'s `resolveApiKey` inside `buildHttpHeaders` on every connect; a resolution failure
  surfaces as the server's `error` status). `apiKey` is never parsed. JSON import/export carries it as its own
  `apiKeyExpression` key — never inferred from `apiKey`; `validateMcpServerInput` rejects a malformed one.
  `exportServersJson()` runs `serializeAllServersJson` in the main process.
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
`deleteMcpServer`/`reorderMcpServers`/`getAllMcpServers`/`getMcpServer`/`setMcpServerEnabled`) — composed on top of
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
- **The API key is a normal, editable field.** Server-returning handlers return the full
  record (`McpServerView` = `McpServer`); the form prefills the key and `updateMcpServer`
  replaces it like every other field (blank → cleared). Keys are stored in plaintext in
  `settings.json`.
- **Stdio env = the process env minus the user's blocklist** (`mcp.env.ts`'s `buildStdioEnv`).
  `process.env` already holds the user's login-shell environment (PATH, JAVA_HOME, PNPM_HOME, … —
  loaded once at startup by `shellenv/shellenv.ts`, which is what fixes a Dock/Finder-launched
  Electron having a minimal env), so toolchain variables reach the server as they do from a
  terminal. Withheld: keys matching the `mcpEnvBlocklist` app setting (Settings → Advanced) —
  comma-separated, case-insensitive, `*` = any characters (`compileEnvBlocklist`); default
  `DEFAULT_MCP_ENV_BLOCKLIST` in `shared/constants` (tokens/secrets/passwords/keys, `AWS_*`,
  `AZURE_*`, `GH_*`/`GITHUB_*`/`GITLAB_*`, `ELECTRON_*`, `NODE_OPTIONS`, `SSH_AUTH_SOCK`); an empty
  value withholds nothing. Read per connect via `mcp.data.ts`'s `getMcpEnvBlocklist`, so an edit
  applies to the next connect, no restart. Per-server `config.env` is merged last (server values
  win, so it is the way to pass a withheld key).
- **`~` is expanded by us, not a shell** (stdio is spawned directly): `expandHome` handles a token
  that is `~` or starts with `~/` (`~\`) in `command`, every `args[i]`, and each `path.delimiter`
  segment of a `config.env` value. `~user` and an embedded `--x=~/y` are left alone.
- Auto-connect at startup waits for `loadLoginShellEnv()` (`main.ts`) so stdio servers are spawned
  with the real PATH; a login shell that fails or takes > 5 s is logged and startup proceeds with
  the env it has.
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
- `McpServer.disabledTools` holds ONLY the tool names the user switched off (absent/empty = all
  enabled; `toStored` dedups and drops an empty list). `getLlmToolsBundle`, `getToolCallLimits`
  and, through the bundle, `callTool`/`resolveQualifiedName` all filter via `exposedTools`, so a
  disabled tool is neither offered to the model nor callable. The GUI edits it in the dialog's
  Tools tab and sends it back with `mcp:update`. The tab's listing comes from `mcp:listTools`
  (`listServerTools`): a connected enabled server answers from cache; otherwise it connects, and a
  DISABLED server is disconnected again right after (probe only — never left running). It uses the
  SAVED config, not unsaved form edits.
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

## TLS trust & key pinning (http servers)

- `McpServer.tlsTrust` is `'system'` (default, CA validation) or `'pinned'` (self-signed servers, e.g. the
  Obsidian Local REST API). Pinned mode passes a custom `fetch` from `mcp.tls.ts` (undici `Agent` with
  `rejectUnauthorized: false`) to `StreamableHTTPClientTransport`; `pinnedKeySha256` is the SHA-256 of the
  leaf certificate's SPKI.
- The pin is checked in a custom undici **connector** after the TLS handshake — NOT in
  `checkServerIdentity`: Node skips that callback once chain validation has failed, which is always the
  case for a self-signed cert (`mcp.tls.test.ts` covers this against a real local TLS server).
- Trust on first use: the first key is recorded by the pinning fetch but persisted (`setPinnedKey`) by the
  manager only after the MCP handshake succeeded. A different key fails the connect with
  `status.certChange`; `mcp:acceptCert` (must echo the displayed key) re-pins, `mcp:rejectCert` disables the
  server. A `system`-trust failure on an untrusted cert sets `status.tlsUntrusted`, which the UI turns into
  "Trust and pin" (`mcp:trustCert`).
- `updateMcpServer` keeps the pin the form sends back only while the server stays pinned on the same URL
  origin; otherwise it is dropped. Export/import carry `tlsTrust` and the pin only for pinned servers.


# settings module

Purpose: the main process's single owner of ALL app settings. Everything
except the API key lives in `<userData>/settings.json` (electron-store, via
`settings.data.ts`); the API key alone stays encrypted at rest via
Electron's `safeStorage` in `apikey.enc` — one module-owner, two files, so
the encrypted key never migrates and `settings.json` holds no secret.
Everything else the app "remembers" about its configuration used to live in
the renderer's `localStorage` (`zustand` `persist`) — it no longer does.

One field of `settings.json` belongs to ANOTHER module: `mcpServers` (MCP
server config, owned by `mcp/` — it used to be a SQLite table, dropped in
migration 0007). It is deliberately OUTSIDE `AppSettings`/`DEFAULT_SETTINGS`
so `settings:get`/`settings:update`/`settings:reset` never see or clobber it,
and is reachable only through this module's two named accessors (see Data &
persistence).

## Public API (from `settings.ts` — the single entry point)
- `getSettings(): AppSettings` — full settings with the decrypted API key
  merged in (in-memory plaintext; `null` key → `undefined`).
- `updateSettings(partial: Partial<AppSettings>): AppSettings` — whitelists
  the partial to `AppSettings` keys (junk-key guard), validates type + range
  of every whitelisted field (`validateSettingsWrite` — the defense-in-depth
  layer below the whitelist; the GUI validates before sending, but a
  compromised/stale renderer or a direct `ipcRenderer.invoke` from an iframe
  could bypass it), routes `apiKey` to
  `saveApiKey()` (may throw when encryption is unavailable), merges the rest
  over the current state and writes. Returns the fresh full settings.
- `resetSettings(): AppSettings` — `DEFAULT_SETTINGS` + cleared API key.
- `onConnectionSettingsChanged(listener: () => void): void` — installs the
  connection re-probe hook (F4.2c): `settings:update` / `settings:reset` fire
  it after a write that moved a connection-relevant key
  (`apiEndpoint` / `apiKey` / `apiType`). The module default is a no-op
  (unit tests / an unwired entry point see no re-probe); `main.ts` installs
  the real listener exactly once at startup, before `registerAllHandlers()`,
  wiring it to `ai/ai.js`'s `refreshConnectionState()`. This hook is how the
  old settings→ai import edge was removed — see "Cross-module dependencies".
- `apiKeyExpression` (setting) — explicit `${env:NAME}` / `${file:path}` alternative
  to the literal `apiKey`; plain text in `settings.json` (a pointer, not a secret),
  validated with `parseExpression` (empty string clears it; anything else must be
  one whole expression). `getSettings()` returns it RAW, and in Expression mode does NOT decrypt `apiKey` at all (no keychain access; the literal stays in `apikey.enc` and is read again once Expression is unticked) —
  resolution is the `secrets/` module's job, done by main-process consumers at use
  time (see `secrets/AGENTS.md`); the renderer never gets a resolved value. It is
  connection-relevant (re-probe on change) and part of `EmbeddingsConfig`.
- `getEmbeddingsConfig(): EmbeddingsConfig` — maps `AppSettings` onto the
  existing `EmbeddingsConfig` (`embeddingsMatchThreshold` → `matchThreshold`,
  `embeddingsMatchMargin` → `matchMargin`) so `embeddings/` needs no change.
- `loadApiKey()` / `saveApiKey(apiKey)` — the encrypted-key pair, unchanged
  semantics: `saveApiKey(undefined)`/`saveApiKey('')` delete the file;
  throws when `safeStorage` encryption is unavailable.
- `SETTINGS_EVENTS` — `settings:get` / `settings:update` / `settings:reset`,
  each with a module-owned `errorContext` (applied by `wrapIpc`), registered by `ipc/ipc.registry.ts`'s `registerAllHandlers`
  (folded into its "simple" group — no `event.sender` need).

`AppSettings`/`SettingsSnapshot` are declared in `@lrd-chat/shared/settings` (the GUI
re-exports `AppSettings` as its `Settings` type; `settings.types.ts` re-exports both) and
`DEFAULT_SETTINGS` lives in `settings.types.ts`. The store wrapper lives in `settings.data.ts`.

**Export note:** `loadApiKey` is exported as part of this module's public
entry point (internal-helper surface — read by `getSettings`'s
merged-key path, not a channel handler) and must stay exported.

## Data & persistence
- `settings.json` (electron-store, `name: 'settings'`) — every setting except
  the API key, PLUS one foreign-owned field: `mcpServers` (owned by `mcp/`,
  full `McpServer[]` records). Atomic writes and default-merging come from
  electron-store; a field added in a newer version gets its `DEFAULT_SETTINGS`
  value automatically for existing installs (`mcpServers` has no default — a
  fresh file simply has no key, and reads fall back to `[]`). No SQLite table.
  `settings.data.ts`'s raw store is PRIVATE to that file: the MCP field is
  reached only through `readStoredMcpServers(): McpServer[]` /
  `writeStoredMcpServers(servers: McpServer[]): void` — a future
  non-AppSettings field gets its own explicit, named accessor, not a raw
  store export.
- `apikey.enc` — the API key, `safeStorage`-encrypted, `mode: 0o600`,
  unchanged.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring.
`ipc/ipc.registry.ts`'s `registerAllHandlers` registers this module's
`SETTINGS_EVENTS` alongside every other channel that needs nothing beyond the
generic loop. The renderer reads this through `useSettings` (plain
per-component state — no zustand copy, no local patching; the
`data:changed` broadcast below is what re-fetches it). The three `settings:*`
channels return a `SettingsSnapshot` (`AppSettings` + derived
`localEmbeddingsModelReady` (via `embeddings/`'s `isModelDownloaded`),
`embeddingsReady` and `autoClassifyActive`, all computed in `toSnapshot`) — never persisted, not in `SETTING_KEYS`.

`settings:update` and `settings:reset` call the `notify/notify.ts` leaf's
`notifier.notifyChanged('settings')` to every open window — ALWAYS after the
synchronous write has committed (the renderer's re-read must not race the
write), and only on success. `settings:get` broadcasts nothing (a read
invalidates nothing). Both write channels ALSO fire the
`onConnectionSettingsChanged` hook when a connection-relevant key
(`apiEndpoint` / `apiKey` / `apiType`) actually moved (`connectionSettingsChanged`
compares the before/after settings) — after the write committed and the
`data:changed` broadcast. The installed listener (wired in `main.ts` to `ai/`'s
`refreshConnectionState`) re-probes in the background; the module default is a
no-op, so nothing touches `ai/` until `main.ts` wires it (F4.2c).

## Invariants / business rules
- The API key is never written to `settings.json`, never logged, and never
  echoed back in an error message — only `log.error('Failed to load API
  key:', error)` (the module logger from `logging/`, scope `settings`) on a
  decrypt failure (logs the underlying error, not the key). It returns to
  the renderer in plaintext ONLY inside
  `getSettings()`'s result (the Settings panel's Show/Hide key field needs
  the value in memory).
- `updateSettings` only persists keys from the `SETTING_KEYS` whitelist —
  unknown keys are dropped, never stored.
- `updateSettings` validates type + range of every whitelisted field before
  writing (F3.4): temperature ∈ [0,2], maxTokens integer ∈ [1,1 000 000],
  apiEndpoint valid http(s) URL, contextTokens integer ≥ 1,
  firstChunkTimeoutSeconds integer ∈ [1,3600] (default 300 — the response timeout `ai/` applies),
  embeddingsMatchThreshold/Margin ∈ [0,1], apiType ∈ {openai,anthropic},
  embeddingsProvider ∈ {local,api}, booleans are booleans, strings are
  strings. A violation throws before any write (neither `settings.json` nor
  `apikey.enc` is touched).
- `saveApiKey(undefined)` and `saveApiKey('')` both delete the stored file —
  there is no "stored empty string" state.
- The main process reads its OWN settings for every AI/classification/title
  call (`ai/ai.ts`, `ai/ai.probes.ts`'s `getModels`,
  `sessions/sessions.titling.ts`, `classification/classification.ts`,
  `sessions/sessions.category.ts`) — those IPC calls no longer accept
  settings as parameters. `ai:testConnection` is the deliberate exception:
  it probes UNSAVED draft values from the Settings panel's "Test
   connection" button, before any `settings:update`.
- **`settings/` never imports `ai/` (F4.2c)** — the connection-reprobe
  trigger on connection-relevant writes is the inverted
  `onConnectionSettingsChanged` hook: this module owns the listener (default
  no-op) and fires it from the channel wrappers; `main.ts` wires it to
  `ai/ai.js`'s `refreshConnectionState()`. Do not re-introduce a settings→ai
  import — the old `settings.ts` → `ai.ts` → `ai.connection.ts` →
  `settings.ts` cycle is what this hook removed.

## Known gotchas
- **Linux `basic_text` safeStorage backend:** on Linux distributions where
  the `libsecret` (GNOME Keyring / KWallet) backend is unavailable,
  `safeStorage` falls back to `basic_text` — which XORs the key with a
  process-local value and stores it in `apikey.enc` with NO real encryption.
  The file is still `mode: 0o600`, but any local user who can read the
  `userData` directory can recover the key. This is an Electron platform
  limitation, not an app bug; the app cannot detect or work around it.
  Documented here because `safeStorage` is the sole encryption layer for the
  backend API key (and, by extension, for any future secret this module
  owns).
- Both `settings.data.ts`'s `getStore()` and this file's `getApiKeyFile()`
  are LAZY singletons/callers: the electron-store `Store` constructor and
  `getDbDir()` resolve `app.getPath('userData')` immediately, and this module
  is imported at the top of `main.ts`, before `app.whenReady()`. Never
  instantiate the store at module scope.
- Imports `safeStorage`/`fs`/`path` from Electron/Node directly —
  already-precedented pattern for a business module reaching into platform
  APIs (`db/db.ts`'s `app.getPath`, `embeddings/embeddings.local.ts`'s
  `app`), not unique to this module.
- If `safeStorage.isEncryptionAvailable()` itself throws (rare,
  platform-dependent), `encryptionAvailable()` catches it and reports `false`
  rather than propagating — `loadApiKey` then returns `null` and
  `saveApiKey` throws its own clear "encryption is not available" message.

## Cross-module dependencies
- Calls into: `db/db.ts` (`getDbDir`), `notify/notify.ts` (`notifier.notifyChanged` —
  the `data:changed` post-write broadcast), `@lrd-chat/shared/constants`
  (defaults + `DataChangedDomain`), `logging/logging.ts` (`createLogger` +
  `registerDebugSettingGetter` — see the note below).
- Called by: `ipc/ipc.registry.ts` (`registerAllHandlers`), and — for
  `getSettings`/`getEmbeddingsConfig` — `ai/ai.ts`, `ai/ai.probes.ts`,
  `sessions/sessions.titling.ts`, `sessions/sessions.category.ts`,
  `classification/classification.ts`.
- **The re-probe hook is INVERTED — this module never imports `ai/`
  (F4.2c).** A connection-relevant write invalidates `ai/`'s cached
  connection state, but the trigger is a hook THIS module owns
  (`connectionListener`, installed via `onConnectionSettingsChanged`): the
  channel wrappers fire the (default no-op) listener, and `main.ts` wires it
  to `ai/ai.js`'s `refreshConnectionState()` at startup, before
  `registerAllHandlers()`. Same inversion pattern as the `notify/` leaf
  (F4.2b) and the `registerDebugSettingGetter` note below. The old
  `settings.ts` → `ai.ts` → `ai.connection.ts` → `settings.ts` cycle is
  broken; `ai/` → `settings/` (reads + the auto-select `selectedModel`
  write) is the only remaining edge and is one-way.
- **The `logging/` dependency is one-way and INVERTED on purpose.** This
  module creates its logger at module scope (`const log =
  createLogger('settings')`) — so `logging/` must NOT import `settings/`
  back (that would be a cycle: `logging → settings → logging`, with
  `createLogger` in the TDZ — it crashed the first build). Instead THIS
  module calls `registerDebugSettingGetter(() => getSettings().debug ===
  true)` at module scope to hand `logging/` a synchronous read of the
  (future) `debug` setting. The getter is only INVOKED later (at
  `createLogger`/level-resolution time), is read-only (no
  `writeSettings`/`saveApiKey`), and is wrapped in a try/catch that treats
  a failure as "debug off", so an early-read failure can never block
  startup. `AppSettings` has no `debug` field yet, so it reads `undefined`
  (→ off) until the setting ships.
- Exceptions to "logic-to-logic only": none.

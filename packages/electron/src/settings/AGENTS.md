# settings module

Purpose: owns the one piece of app configuration that needs more than a renderer-local store — the
AI API key, encrypted at rest via Electron's `safeStorage` rather than kept in plain
`localStorage`/JSON.

## Public API (from `settings.ts` — the single entry point)
- `loadApiKey()` — reads and decrypts the stored key; returns `null` if nothing is stored,
  encryption isn't available, or decryption fails (never throws — logs and returns `null`).
- `saveApiKey(apiKey)` — encrypts and writes the key; an empty/undefined key deletes the stored
  file instead. Throws if `safeStorage` encryption isn't available on this platform.
- `SETTINGS_EVENTS` — this module's own IPC channel/handler pairs, registered by
  `ipc/ipc.registry.ts`'s `registerAllHandlers` (folded into its "simple" group — no
  `event.sender` need, see "IPC surface" below).

`settings.ts` directly implements all of the above — it's a small module with no private siblings.

## Data & persistence
None (no SQLite table). The encrypted key lives at `<userData>/apikey.enc` on disk, written with
`mode: 0o600`. `getApiKeyFile()` is lazy — it calls `db/db.ts`'s `getDbDir()` (which calls
`app.getPath('userData')`), and this module is imported at the top of `main.ts`, before
`app.whenReady()` — calling `app.getPath` any earlier would throw.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring.
`ipc/ipc.registry.ts`'s `registerAllHandlers` registers this module's `SETTINGS_EVENTS`
(`settings:loadApiKey`/`settings:saveApiKey`) alongside every other channel that needs nothing
beyond the generic loop.

## Invariants / business rules
- The API key is never logged or echoed back in an error message — only `console.error('Failed to
  load API key:', error)` on a decrypt failure, which logs the underlying error, not the key.
- `saveApiKey(undefined)` (renderer clears the field) and `saveApiKey('')` both delete the stored
  file — there's no "stored empty string" state.

## Known gotchas
- Imports `safeStorage`/`fs`/`path` from Electron/Node directly — already-precedented pattern for
  a business module reaching into platform APIs (`db/db.ts`'s `app.getPath`,
  `embeddings/embeddings.local.ts`'s `app`), not unique to this module.
- If `safeStorage.isEncryptionAvailable()` itself throws (rare, platform-dependent),
  `encryptionAvailable()` catches it and reports `false` rather than propagating — `loadApiKey`
  then returns `null` and `saveApiKey` throws its own clear "encryption is not available" message.

## Cross-module dependencies
- Calls into: `db/db.ts` (`getDbDir`).
- Called by: `ipc/ipc.registry.ts` (`registerAllHandlers`).
- Exceptions to "logic-to-logic only": none.

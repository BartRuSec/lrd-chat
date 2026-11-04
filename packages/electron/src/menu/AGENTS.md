# menu module

Purpose: the native application menu (installed on `app.whenReady()` from
`main.ts`). Reproduces Electron's default menu via roles so standard
shortcuts keep working, and adds log access under **File**.

## Public API (`menu.ts`)
- `installAppMenu()` — builds and sets the application menu.
- `buildMenuTemplate()` — the template (exported for tests).
- `openLogsFolder()` — `shell.openPath(resolveLogDir())`.
- `showLatestLogFile()` — reveals the newest uncompressed `lrd-chat-*.log`;
  falls back to the folder when none exists.

## Invariants
- `shell.openPath` resolves to an error string (never rejects) — non-empty
  means failure; failures are logged and shown via `dialog.showErrorBox`.
- View's reload / devtools roles are dev-only (`!app.isPackaged`) — packaged
  builds have `devTools: false`.
- Labels are hard-coded English (the app has no i18n).

## Cross-module dependencies
- Calls into: `electron`, `logging/` (`createLogger`, `resolveLogDir`).
- Called by: `main.ts`.

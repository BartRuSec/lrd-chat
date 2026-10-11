# logging module

Purpose: the main process's only logging facility (F3.6). One winston
logger per module scope — every main module does
`const log = createLogger('<module>')` at module scope instead of using
`console.*`. Rotating JSON-lines file under `app.getPath('logs')` plus a
readable console transport in dev. The GUI's `console.*` is NOT this
module's job; renderer-side errors ARE routed here over the `log:write` IPC
channel (F3.6c — see `LOG_EVENTS` in the Public API).

## Public API (from `logging.ts` — the single entry point)
- `createLogger(scope: string): winston.Logger` — the ONLY way main
  modules obtain a logger (arrow function per convention). Composes:
  timestamp → error flattening → `redact()` → scope stamp, then per
  transport: `json()` for the file, colorized printf line for the console.
  (Custom formats are built as logform `Format` INSTANCES — the top-level
  `winston.format(fn)` returns a curried factory, which `combine` rejects;
  see the `makeFormat` helper in `logging.ts`.)
- `redact(): winston.Logform.Format` — the redaction format (see
  Invariants). Exported so the crash-handler and renderer-`log:write`
  sub-phases reuse the SAME rules instead of reinventing them.
- `registerDebugSettingGetter(getter: () => boolean): void` — how
  `settings/` hands this module a synchronous read of the (future) `debug`
  setting. Inverts the dependency so this module never imports `settings/`
  (see Known gotchas).
- `resolveLogDir(): string | null` — `app.getPath('logs')` with the
  directory guaranteed to exist, or `null` when the path is unusable (the
  crash-handler sub-phase places crash dumps next to the rotating logs).
- `flushLoggers(): Promise<void>` — the exit-path drain (F3.6b): awaits
  every pending write in the rotating file transports of ALL loggers
  created via `createLogger` (each scope owns its own transports and
  winston has no global flush, so `logging.ts` retains every created
  logger in a module-level set). Each file transport's stream is ended and
  its `finish` awaited — after the flush resolves, the buffered lines are
  guaranteed on disk. Closing is TERMINAL (a transport cannot write after
  it), so call it ONLY on exit paths (`before-quit`, fatal-error exit —
  `main.ts` wraps it in a bounded wait so a wedged transport cannot hold
  quit/exit hostage). The dev console transport writes synchronously and
  is skipped. Never rejects.
- `resolveLogLevel(): 'debug' | 'info'` — the level a fresh logger gets.
- `isDevelopment(): boolean` — `NODE_ENV === 'development'`.
- `LOG_LEVELS` — `{ error, warn, info, debug }` (the only four levels).
- `REDACTED` — the sentinel stamped over credentials (`[REDACTED]`).
- `LOG_EVENTS` — the `log:write` channel/handler pair (F3.6c). Registered by
  `ipc/ipc.registry.ts` through its generic `registerEvents` loop, so it
  INHERITS the loop's fail-closed sender-frame check (no separate check). The
  handler writes a renderer-routed error through a module-scope `renderer`
  logger (a fixed scope, so those lines are greppable) — the SAME redacting
  pipeline every main module uses. The GUI's `useErrorBoundary` hook raises the
  user-facing toast first, then fires this channel off; the main process only
  logs (it never re-surfaces it to the user). `stack` is optional (a rejection
  reason that isn't an `Error` has none).

## Transports & levels
- **File** (always, when the logs dir is resolvable):
  `winston-daily-rotate-file` — `lrd-chat-%DATE%.log` (daily,
  `datePattern: 'YYYY-MM-DD'`), `maxSize: '10m'`, `maxFiles: '14d'`,
  `zippedArchive: true`. Lines are JSON (`level`, `message`, `scope`,
  `timestamp` + redacted meta).
- **Console** (dev only — `isDevelopment()`): readable, colorized
  `timestamp level (scope) message {meta}`. NO console transport in
  packaged builds, ever. `scripts/dev.mjs` sets `NODE_ENV=development` on
  the Electron process so the standard `pnpm dev` flow gets it.
- **Level**: `debug` only when `NODE_ENV === 'development'` OR the app's
  `debug` setting is on, else `info`. The `debug` setting is read through
  the getter `settings/` registers via `registerDebugSettingGetter` — NOT
  by importing `settings/` (that would cycle). Until a getter is registered
  (fresh import / unit tests) the setting is treated as OFF, and
  `AppSettings` has no `debug` field yet anyway, so it is off until that
  setting ships. The level is pinned per logger instance (resolved at
  `createLogger` time); toggling the setting takes effect from the next
  app start.

## Invariants / business rules
- **Redaction is on for BOTH transports** (file AND dev console):
  - meta keys matching credential names (`apiKey`, `Authorization`,
    `token`, `secret`, `password`, `credential`, `auth`, …) → `[REDACTED]`;
  - every string (including the log `message` — call sites template error
    text into it) is scrubbed for `Bearer <token>` and `sk-…` key shapes;
  - meta keys named like a body (`content`, `body`, `fileContent`,
    `rawBody`, …) → `[CONTENT-OMITTED]` — the mechanical backstop for the
    call-site rule "never log chat-message bodies or file contents";
  - second-argument `Error`s are re-shaped to `{ name, message, stack }`
    with message/stack scrubbed (winston flattens such an Error into the
    line, so that is where an error's text can leak a key).
- **Logging must never crash the module that imports it**: if
  `app.getPath('logs')` is unusable (bare unit-test mocks, very early
  startup) the file transport is dropped and the logger is console-only
  (dev) or a no-op — the level-resolution read of the settings store is
  try/catch-guarded the same way.
- Scope names are the folder names (`main`, `ai`, `mcp`, `sessions`,
  `messages`, `settings`, `classification`, …) — one logger per module
  file, module-scope const, same convention as the other modules'
  singletons.

## Known gotchas
- **Do NOT import `settings/` from `logging/`** — it would create an import
  CYCLE. `settings.ts` (like every other module) calls `createLogger(...)`
  at module scope — so if `logging.ts` imported `settings.ts`, evaluating
  `logging.ts` would pull in `settings.ts` → back to a half-initialised
  `logging.ts`, and `createLogger` would be in the TDZ
  (`TypeError: createLogger is not a function`). That is exactly what
  happened on the first build. (The original crash path ran
  `settings.ts` → `ai.ts` → `logging.ts`; the settings→ai edge is gone
  since F4.2c — the two-hop `logging → settings → logging` cycle is the one
  to avoid now.) The dependency is therefore INVERTED:
  `settings/` calls `registerDebugSettingGetter(...)` to hand `logging/` a
  synchronous read of the (future) `debug` setting, and `logging/` imports
  nothing from `settings/`. If you add a new module-scope `createLogger`
  call or a new `settings/` import into `logging/`, the cycle returns.
 - `winston` / `winston-daily-rotate-file` are production dependencies of
   `@lrd-chat/electron`. electron-vite BUNDLES them into `dist/main/main.js`
   (it does NOT auto-externalize plain-JS `dependencies` — the main build's
   `rollupOptions.external` is `['electron']`, and Rollup only lifts out what
   it can't inline: the native `better-sqlite3`, `@modelcontextprotocol/sdk`,
   `ajv*`). This is the SAME treatment the build already gives `ai` and
   `electron-store` (verify: `dist/main/main.js` contains winston's code —
   e.g. `__winstonError`, `createLogger$1` — and has NO `require("winston")`).
   Consequence: the packaged app resolves winston from the bundle, not from
   `node_modules` — but keep it in `dependencies` (not devDependencies) since
   it is a genuine runtime dependency of the source and electron-builder ships
   it regardless. Do NOT "fix" this by adding `winston` to the build's
   `external` list — that would diverge from the project's established
   bundle-most-deps pattern.
- The rotating file is opened lazily by winston-daily-rotate-file; a test
  that asserts on file contents must give the stream a tick before
  reading (see `logging.test.ts`'s `readLogLines`).

## Cross-module dependencies
- Calls into: `electron` (`app.getPath('logs')`) ONLY. Deliberately no
  `settings/` import (see Known gotchas) — the `debug`-setting read is
  handed in from `settings/` via `registerDebugSettingGetter`.
- Called by: every main module that logs — `main.ts`, `ai/ai.ts`,
  `mcp/mcp.ts`, `sessions/sessions.titling.ts`,
  `sessions/sessions.category.ts`, `messages/messages.recovery.ts`,
  `settings/settings.ts`, `classification/classification.ts`,
  `classification/classification.centroid.ts`. `settings/settings.ts`
  also calls `registerDebugSettingGetter` (the inverted `debug`-setting
  read). `main.ts` also calls `flushLoggers` on the exit paths (F3.6b:
  `before-quit` cleanup and the fatal-error exit), bounded by its own
  timeout.

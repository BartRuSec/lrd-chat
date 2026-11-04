# LRD Chat — Agent Guide

Canonical startup document for coding agents. Read this first; then follow the links instead of duplicating their content here.

## Project

Local desktop AI chat client (Electron + React + MUI) that talks to an OpenAI- or Anthropic-compatible backend (default `http://localhost:8000/v1`). pnpm monorepo:

| Path | Package | Purpose |
|---|---|---|
| `packages/electron/` | `@lrd-chat/electron` | Main process: `src/main.ts`, `src/preload.ts` (fixed Vite build entry — a shim over `src/ipc/ipc.preload.ts`, which holds the renderer-exposed `window.electron` API), `src/ipc/*` (thin channel registration/glue only, plus the preload API), `src/db/*` (pure infra: connection + migrations — business queries live in the domain modules), `src/logging/` (winston module loggers — F3.6), and one folder per business domain — `sessions/`, `categories/`, `messages/`, `mcp/`, `classification/`, `embeddings/`, `files/`, `ai/`, `settings/`, `turns/` — each with its own `AGENTS.md` — plus `shellenv/` (loads the login-shell environment into `process.env` at startup); shared types `src/types.ts` |
| `packages/gui/` | `@lrd-chat/gui` | React renderer: `src/components/` (Atomic-Design tiers — catalog in `packages/gui/COMPONENTS.md`), zustand `src/stores/`, `src/hooks/`, `src/utils/`, plus `e2e/` Playwright specs |
| `packages/shared/` | — | `src/constants.ts` (default endpoint, model, timeouts, caps); imported via the `@lrd-chat/shared` alias |

Stack: Electron 43, electron-vite 5 / Vite 5, React 18, MUI 6, zustand 5, better-sqlite3 (native module), TypeScript 5.6 (strict), Vitest 2, Playwright 1.61, ESLint 10 (flat config). Node 24 (`.mise.toml`), pnpm 10.

## Commands

| Command | Purpose |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm dev` | Dev mode: Vite on 5173 + Electron with CDP on 9222 (orchestrated by `dev.mjs`) |
| `pnpm build` | electron-vite build: main + preload + renderer |
| `pnpm lint` / `pnpm typecheck` | ESLint / `tsc --noEmit` across packages |
| `pnpm test` | Unit tests (Vitest); `pnpm test:gui` / `pnpm test:electron` per package |
| `pnpm e2e` | Playwright specs in `packages/gui/e2e/` |
| `pnpm release:verify` | Full gate: icons:validate + typecheck + lint + test + build |
| `pnpm version:bump <patch\|minor\|major>` | Bump version everywhere, run the gate, commit + tag locally |
| `pnpm package[:mac\|:win\|:linux\|:platform]` | Package for all targets, one target, or the current host |

**Green gate = `pnpm lint` + `pnpm typecheck` + `pnpm test` + `pnpm build` all pass.** Full reference and troubleshooting: `docs/COMMANDS.md`.

## Repo map

- `docs/` — deep documentation, **English-only**; link to it, never duplicate it:
  - `ARCHITECTURE.md` — processes, IPC, stores, database, build, AI integration, MCP
  - `CONVENTIONS.md` — coding conventions (React, MUI, Zustand, TypeScript, Electron)
  - `TESTING.md` — unit + E2E patterns and the mock profile
  - `COMMANDS.md` — command reference, debugging, troubleshooting
  - `USER-GUIDE.md` — user-facing behaviour · `BUILD-AND-RELEASE.md` — packaging and release
- `packages/gui/COMPONENTS.md` — GUI component catalog. **Consult it before adding or hunting for a component**; it exists so you can open one file instead of the whole `src/components/` tree.
- `packages/electron/src/<module>/AGENTS.md` — Per-module spec for sessions/, categories/, messages/, mcp/, classification/, embeddings/, files/, ai/, settings/, turns/ — read before exploring that module's code; update in the same commit as any change to its public API/invariants.
- `ctx/` — working orchestrator context for the **current** feature: read `ctx/plan.md` and `ctx/progress.md` before starting work. **Gitignored (local only).**
- `ctx/arch/` — finished features, archived per-feature (history reference).
- `.opencode/agents/` — agent definitions for the orchestrator workflow (planner → coder → critic → documentation); `small-feature` is the fast path for small changes (≤2 layers, no DB migration / new IPC) that skips `ctx/` entirely; the coder is the only agent that modifies source.
- `.github/workflows/` — `validation.yml` (PR/main: install → icons → lint → typecheck → test → build), `release.yml` (tag `v*`: electron-builder mac/win/linux matrix).
- `scripts/` — icon generation/validation.

## Working rules

- Documentation is **English-only**.
- When starting a feature: read `ctx/plan.md` + `ctx/progress.md` first, then only the source files the plan names and their direct dependencies. If `ctx/` is missing (fresh clone / not checked out), skip it and start from `AGENTS.md` + `docs/` instead.
- When a feature completes: update the affected `docs/` pages — only the sections that changed.
- SQLite is the source of truth for session/message history; the GUI reads history from the DB at send time. The main process owns a generation turn's outcome: `turns/` persists the assistant row + stop/fail marker and runs titling/classification, so a closed window never loses an answer.
- When starting work inside a business module under `packages/electron/src/` (sessions/, categories/,
  messages/, mcp/, classification/, embeddings/, files/, ai/, settings/, turns/): read ONLY that module's `AGENTS.md`
  first — do not explore the rest of `packages/electron/src/` or re-read `docs/ARCHITECTURE.md`'s
  backend sections up front. Only read the `.types.ts`/`.data.ts`/`.ts` source for the specific
  function you're about to touch, and only look outside the module (a sibling AGENTS.md,
  ARCHITECTURE.md, a grep) when the task genuinely spans modules or the AGENTS.md doesn't answer the
  question. `db/` and `ipc/` are infra/glue, not business modules, and have no per-folder AGENTS.md.
- When you finish a change to a module's public API, data shape, or business rules: update that
  module's `AGENTS.md` in the same commit — a must, the same way a schema change must update
  `baseSchema.ts` (see Database → Schema Migrations). This is the LAST step of the implementation,
  not an afterthought for a later pass.
- Module-internal implementation detail (which file holds which function, business rules,
  invariants, gotchas) belongs in that module's `AGENTS.md` — never re-document it in
  `docs/ARCHITECTURE.md`. If you're about to add a paragraph to ARCHITECTURE.md that only describes
  one backend module's internals, put it in that module's AGENTS.md instead and leave at most a
  one-line pointer in ARCHITECTURE.md.
- `docs/ARCHITECTURE.md` stays for genuinely cross-cutting architecture: the Electron process split,
  the IPC bridge pattern and channel contract, cross-process sequence flows, and everything GUI-side
  (stores, components, hooks) — none of that has a per-module AGENTS.md home.

## Conventions

Full set in `docs/CONVENTIONS.md`. The ones that change your first action:

- All functions are arrow functions.
- **Atomic Design is mandatory** for GUI components: create each in the correct tier (`atoms/` → `molecules/` → `organisms/` → `layouts/`), composing downward only, and check `packages/gui/COMPONENTS.md` for an existing component before writing a new one.
- **Import boundaries are lint-enforced (warn)**: from outside `packages/electron/src/<m>/` only the entry `<m>.ts` and `*.types.ts` may be imported; GUI code must not import the electron package (type-only re-exports excepted); Atomic tiers compose downward only; `modules ↛ ipc/` is enforced (F4.2b — the `notify/` leaf broke the last such import; main.ts / preload.ts are not business modules and stay exempt). Rules live in the root `eslint.config.mjs`; pre-existing violations: `ctx/arch-debt/baseline-F4.1.md`.
- IPC channel names are `domain:action` (`session:*`, `messages:*`, `ai:*`, `files:*`, `mcp:*`, `categor:*`, `settings:*`). The renderer talks only through `window.electron` (contextBridge, `packages/electron/src/ipc/ipc.preload.ts`). Every request/response channel's name, wire args and result are declared ONCE in `packages/shared/src/ipc.ts` (`IpcInvokeMap`; fire-and-forget in `IpcSendMap`): the preload calls channels through a typed `invoke`/`send`, and each module wraps its `*_EVENTS` array in `defineEvents(...)`, so a handler that drifts from the map fails `pnpm typecheck`. Add a channel there first. **Failure contract:** an invoke handler rejects; its module declares the user-facing phrase as the entry's `errorContext` and the registry's `wrapIpc` rethrows `Failed to <context>: <message>` (bare message, original error logged with stack, kept as `cause`). Only background fire-and-forget channels (`categor:classifySession`, `categor:refreshCentroids`) swallow-and-log; an entry with no `errorContext` owns its full error text (`mcp:add`/`update`/`import`). `notifyChanged` stays inside the handler, after the write commits.
- **All streaming progress rides one channel**, `ai:stream-event`, as a discriminated `StreamEvent`. Adding a kind of progress report means adding a union variant, never a channel.
- **User-facing messages go to `uiStore.showToast`** — one queue, one `ToastHost`. Do not add a component-local `Snackbar` or drill an `onError` callback.
- **Prefer reusing an existing IPC channel or store over adding one.**
- Cross-process types are declared ONCE in `packages/shared/src/types.ts` (settings shape in `shared/src/settings.ts`, stream protocol in `shared/src/stream.ts`, the turn reducer in `shared/src/turn.ts`) and imported through `@lrd-chat/shared/*`; `packages/electron/src/types.ts` and `packages/gui/src/types/index.ts` re-export them so existing imports keep working and declare only process-local types (electron: `EmbeddingsConfig`, `AgenticMessage`, `LlmTool`, …; GUI: `Toast`, `Theme`, …). Add a type used by both processes to `shared/src/types.ts`, not to both files. The one remaining cross-package import is the type-only `LRDChatAPI` (`typeof lrdChatApi` in `packages/electron/src/ipc/ipc.preload.ts`) via the `@lrd-chat/electron/preload` alias — lint-enforced type-only. It stays `typeof lrdChatApi` (constrained by the `IpcInvokeMap`-typed `invoke`) — a hand-written interface would re-duplicate the preload, and the method names/arg packing differ from the channels.
- **DB schema changes touch both `baseSchema.ts` and a new migration file** — base schema is kept always current for fresh installs, not frozen; see `docs/CONVENTIONS.md` → Schema Migrations.

## Testing

Patterns and the mock profile: `docs/TESTING.md`.

- Unit tests are colocated (`*.test.ts` / `*.test.tsx`). GUI runs in jsdom with `packages/gui/src/test/setup.ts` (mocks `window.electron` and `localStorage`); the electron package runs node-side.
- E2E is a **single offline mock profile** — no live backend, no Electron CDP, no SQLite, no build step. `pnpm e2e` = `playwright test --project=mock --workers=3`.
- Worker caps live in config (`maxWorkers` in both `vitest.config.ts`, `workers: 3` in `playwright.config.ts`) — never pass limits after `--` (Vitest treats that as a file filter). Run tests via `pnpm test:gui` / `pnpm e2e`, one run at a time, and don't leave vite/chromium processes behind.
- **E2E is slow: ~2 minutes wall time, sometimes up to 3 minutes.** Budget at least 300,000 ms if your shell tool's `timeout` is in milliseconds, and don't assume a hang before then.

## Gotchas

- Ports: Vite `5173`, Electron CDP `9222`, AI backend `8000`.
- The `settings` ↔ `ai` dependency is **one-way: `ai` → `settings` only** (F4.2c). `ai.connection.ts` reads settings and writes `selectedModel` on auto-select; the connection-reprobe trigger on connection-relevant settings writes is a hook in `settings.ts` (`onConnectionSettingsChanged`) wired to `refreshConnectionState()` in `main.ts` — `settings.ts` never imports `ai/` (the cycle that used to be here is broken; do not re-introduce the settings→ai edge). See `packages/electron/src/ai/AGENTS.md` → Cross-module dependencies.
- `better-sqlite3` is a native module (allowed build in `pnpm-workspace.yaml`); it needs a rebuild after an Electron/Node upgrade.
- DB file: `app.getPath('userData')` + `lrd-chat.db` (WAL; on macOS today, `~/Library/Application Support/LRD Chat/lrd-chat.db`) — base schema in `db/schema/baseSchema.ts`, migrations applied by `db/migrate.ts`.
- `ctx/**` is gitignored — never rely on it existing in a fresh clone.

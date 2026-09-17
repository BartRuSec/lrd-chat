# LRD Chat — Agent Guide

Canonical startup document for coding agents. Read this first; then follow the links below instead of duplicating their content here.

## Project

Local desktop AI chat client (Electron + React + MUI) that talks to an OpenAI-compatible backend (default `http://localhost:8000/v1`). pnpm monorepo:

| Path | Package | Purpose |
|---|---|---|
| `packages/electron/` | `lrd-chat-electron` | Main process: `src/main.ts`, `src/preload.ts` (exposes `window.electron`), `src/ipc/*` channel handlers, SQLite layer `src/db/db.ts` |
| `packages/gui/` | `lrd-chat-gui` | React renderer: `src/components/` (Atomic-Design tiers — catalog in `packages/gui/COMPONENTS.md`), zustand `src/stores/`, `src/hooks/`, `src/utils/`, plus `e2e/` Playwright specs |
| `packages/shared/` | — | `src/constants.ts` (default endpoint, model, timeouts); imported via the `@lrdchat` alias |

Stack: Electron 43, electron-vite 5 / Vite 5, React 18, MUI 6, zustand 5, better-sqlite3 (native module), TypeScript 5.6 (strict), Vitest 2, Playwright 1.60, ESLint 10 (flat config). Node 22 (`.mise.toml`), pnpm 10.

## Commands

| Command | Purpose |
|---|---|
| `pnpm install` | Install dependencies |
| `pnpm dev` | Dev mode: Vite on 5173 + Electron with CDP on 9222 (orchestrated by `dev.mjs`) |
| `pnpm build` | electron-vite build: main + preload + renderer |
| `pnpm lint` / `pnpm typecheck` | ESLint / `tsc --noEmit` across packages (`lint:gui`-style filters available per package) |
| `pnpm test` | Unit tests (Vitest, all packages); `pnpm test:gui` / `pnpm test:electron` per package |
| `pnpm e2e` | Builds, then runs Playwright specs in `packages/gui/e2e/` |
| `pnpm release:verify` | Full gate: icons:validate + typecheck + lint + test + build |
| `pnpm package:platform` | Build + package native installer for the current platform |

**Green gate = `pnpm lint` + `pnpm typecheck` + `pnpm test` + `pnpm build` all pass.** E2E is a single offline mock profile (no live backend); run with `pnpm e2e` (see Testing).

## Repo map

- `docs/` — the deep documentation (English-only; link to it, never duplicate it):
  - `architecture.md` — full architecture, IPC, stores, database, build
  - `conventions.md` — coding conventions (React, MUI, Zustand, TypeScript)
  - `testing.md`, `tests-e2e.md` — unit and e2e patterns
  - `commands.md` — command reference and troubleshooting
  - `build-and-release.md`, `user-guide.md`, `index.md`
- `ctx/` — working orchestrator context for the **current** feature: read `ctx/plan.md` and `ctx/progress.md` before starting work on a feature. **Gitignored (local only).**
- `ctx/arch/` — **finished** features, archived in numbered per-feature directories (history reference).
- `.opencode/agents/` — agent definitions for the orchestrator workflow (planner → coder → critic → documentation); the coder is the only agent that modifies source.
- `.github/workflows/` — `validation.yml` (PR/main: install → icons → lint → typecheck → test → build), `release.yml` (tag `v*`: electron-builder mac/win/linux matrix).
- `scripts/` — icon generation/validation (`generate-icons.mjs`, `validate-icons.mjs`).

## Working rules

- Documentation is **English-only**.
- When a feature completes: update `docs/` and the "Recent Changes" section of `README.md`.
- When starting a feature: read `ctx/plan.md` + `ctx/progress.md` first, then only the source files listed in the plan and their direct dependencies.
- SQLite is the source of truth for session/message history; the GUI reads history from the DB at send time.

## Conventions (summary)

- All functions as arrow functions (see `docs/conventions.md` for the full set).
- GUI components: always follow Atomic Design — create new components in the correct tier (`atoms/` → `molecules/` → `organisms/` → `templates/` / `layouts/` → `pages/`), composing downward only; consult the catalog in `packages/gui/COMPONENTS.md` before adding a new component.
- IPC: channel names are `domain:action` (`session:*`, `messages:*`, `ai:*`, `files:*`, `settings:*`, `app:*`). The renderer talks only through `window.electron` (created in `packages/electron/src/preload.ts` via contextBridge). Shared types live in `packages/electron/src/types.ts`; shared constants in `packages/shared/src/constants.ts`.
- Prefer reusing existing IPC channels and stores over adding new ones.
- Zustand stores: `chatStore`, `sessionStore`, `settingsStore`, `uiStore` in `packages/gui/src/stores/`. Note: `sessionStore` is deliberately dynamic-imported in `settingsStore` to break a store cycle — do not "fix" the resulting Rollup warning.

## Testing

- Unit tests: `*.test.ts` colocated with source. GUI runs in jsdom with globals, setup in `packages/gui/src/test/setup.ts` (mocks `window.electron`); electron package runs node-side.
- E2E: `packages/gui/e2e/*.spec.ts` (Playwright, single offline **mock** profile — 10 files, 95 tests (1 static skip, 94 passing)). All specs inject one deterministic in-page `window.electron` mock (`helpers/mock-electron.ts`) and run against the Vite dev server: no live backend, no Electron CDP, no SQLite, no build step. `pnpm e2e` = `playwright test --project=mock --workers=3` (parallel, ~2.0 min, 0 flaky across 3 runs).
- **Known pre-existing skip** (the sole skip in the suite):
  - `model-selector.spec.ts` — "model selector disabled when LM Studio is unreachable" (Playwright init-script ordering makes it unreliable; skipped since the original session).
- The suite is fully offline — **no live OpenAI-compatible backend is required** (the live profile was removed; see `docs/tests-e2e.md`).

**E2E takes ~2 minutes wall time** (parallel, 3 workers). Budget at least 300,000 ms if your shell tool's `timeout` is in milliseconds.

## Gotchas

- Ports: Vite `5173`, Electron CDP `9222`, AI backend `8000`.
- `better-sqlite3` is a native module (allowed build in `pnpm-workspace.yaml`); if it misbehaves after an Electron/Node upgrade it needs a rebuild.
- DB file (macOS): `~/Library/Application Support/lrd-chat/lrd-chat.db` (WAL, schema v2 with migration in `db/db.ts`).
- `ctx/**` are gitignored — never rely on them being present in a fresh clone; they are local session state.

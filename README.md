# LRD Chat

**LRD Chat** — Local desktop AI chat client with AI endpoint integration.

## Quick Start

```bash
pnpm install          # Install dependencies
pnpm dev              # Run dev (Vite + Electron)
pnpm build            # Build for production
pnpm icons:generate   # Regenerate tracked platform icons
pnpm icons:validate   # Validate icon formats and dimensions
pnpm package:platform # Build and package the current platform
pnpm test             # Run all tests
```

## Recent Changes

- **2026-09-17** — **MCP server row: name truncation + attachment badge.** Long server names in Settings → **MCP Servers** now truncate to a width-measured `<start>…` (a hidden measure span + `ResizeObserver` + binary search) and show the **full name in a tooltip** on hover, so a narrow panel no longer clips names mid-word. The **“no files” chip was replaced with a crossed-out attachment icon** (a diagonal strike over the `Attachment` icon, same tooltip) — a compact visual for servers that don’t read attachments. Purely presentational (`McpServerRow`); same `data-testid` contracts (the no-files badge now also exposes `aria-label="Attachments: <name>"`), full gate green (unit + lint + typecheck + build).
- **2026-09-16** — **Layout reorganization ("Layout A")** and **app-title fix**: the session list (`Sidebar`) is now a **full-height vertical column pinned to the top-left**, the chat sits to its right, and the top bar is **narrowed by the sidebar's width** (spanning only the chat + settings region). The **"LRD Chat" text was removed** from the top bar (the logo is kept). The app title was corrected from **"yaach" → "LRD Chat"** via the document `<title>` in `packages/gui/index.html` (there is **no system tray** in this app). **Purely presentational** — no store/IPC/DB/type/preload changes.
- **2026-09-17** — **GUI components restructured into Atomic-Design tiers.** `packages/gui/src/components/` is now tiered: `atoms/` (7) → `molecules/` (11) → `organisms/` (13) → `layouts/` (1 — `AppTopBar`, extracted from `App.tsx`'s toolbar). Large components were split into smaller single-responsibility files (e.g. `ChatWindow` → `MessageList` + `BackgroundGenerationToast`; `Sidebar` → `SessionRow` / `SessionBadges` / `MarqueeTitle`; the Settings dialog → per-section organisms; the MCP dialog → `McpServerForm` / `McpServerRow` / `EnvVarRows`). The app is presentationally unchanged — same DOM, same `data-testid`/`aria-label`s, same visible text, same store/IPC contracts — and the full gate is green (unit + e2e). New catalog: **`packages/gui/COMPONENTS.md`**; updated component table in [docs/architecture.md](docs/architecture.md).
- **2026-09-16** — **Attachments reach the model.** A PDF or DOCX used to be persisted, rendered as a chip, and then dropped from the request — the model answered "I received no attachment", truthfully. Attachments are now always announced, and when a connected MCP server can read the file type (Apache Tika, an OCR server, a converter) its text is extracted **before** the message is sent. Which tool handles which file type is **detected, not configured**; the only opt-out is a per-server switch in Settings → **MCP Servers**. When nothing can read the file, the model is simply told where it is, so you can follow up with "run this script" or "use Tika on it" and the existing tool loop does the rest. Files a tool produces (`docx → pdf`) appear as chips you can save or attach. Also fixed: messages with an attachment over ~16 KB used to delete the whole turn, an attachment could not be sent without typing text, and `.md` files were treated as binary. The context window size is now configurable (Settings → **Generation**) — the backend never reports it, so the app assumed 8192 and wasted most of a large-context model. See [docs/user-guide.md](docs/user-guide.md#attachments) and [docs/architecture.md](docs/architecture.md#sending-attachments-to-the-model).
- **2026-09-16** — **E2E test-rationing**: collapsed the Playwright suite into a **single offline mock profile** (live profile removed). All specs now share one deterministic in-page `window.electron` mock (`packages/gui/e2e/helpers/mock-electron.ts`) that returns a canned AI response — **no live backend, no Electron CDP, no SQLite, no build step**. Result: **86 pass / 1 skip / 0 flaky**, ~2.0 min, 3 workers (3 consecutive runs). `pnpm e2e` = `playwright test --project=mock --workers=3`. See [docs/tests-e2e.md](docs/tests-e2e.md) and [docs/testing.md](docs/testing.md).
- **2026-09-14** — Added **per-server credentials** for MCP servers: **stdio** servers can define **environment variables** applied to the spawned process (merged over the base env, server values win); **http(s)** servers can store a **per-server API key**, sent as `Authorization: Bearer <key>` on every request. Both are edited in the Add/Edit MCP server dialog (Settings → **MCP Servers** → **Add Server** / Edit icon) and stored in the existing MCP config. MCP list rows now show a credentials badge (`env: N` for stdio with env, `API key` for http with a key). The Settings dialog was reorganized into unified bordered section cards (**MCP Servers** / **Connection** / **Generation** / **Appearance**); each field carries its own label. See [docs/user-guide.md](docs/user-guide.md#mcp-servers) and [docs/architecture.md](docs/architecture.md#mcp-subsystem).
- **2026-09-14** — Fixed stdio **MCP server connections** and added a real **edit** action. Stdio servers now spawn with an augmented `PATH` (a cached login-shell probe plus static fallback dirs) so bare commands like `mcp-wrapper` in `~/.local/bin` resolve, and connection failures show a friendly inline reason with a **Retry** button; configured servers can be edited in place (Settings → **MCP Servers** → Edit icon). See [docs/user-guide.md](docs/user-guide.md#mcp-servers) and [docs/architecture.md](docs/architecture.md#mcp-subsystem).
- **2026-09-12** — Added an **Anthropic-compatible** backend, selectable via the new **API type** setting in Settings (OpenAI / Anthropic; default `openai`, backward compatible). The same endpoint URL switches request/response format and auth scheme (Anthropic: `POST /v1/messages`, `x-api-key` + `anthropic-version`; OpenAI: `/chat/completions`). All LM Studio model **load/unload** removed — model listing still works for both API types via `/v1/models`.
- **2026-09-13** — Added **MCP (Model Context Protocol)** server management in Settings: configure **stdio** (command) or **http(s)** servers, connect/disconnect, and delete them; MCP tools are transparently invoked during chat and **tool-usage chips** appear inline in responses. See [docs/user-guide.md](docs/user-guide.md#mcp-servers) and [docs/architecture.md](docs/architecture.md#mcp-subsystem).
- **2026-09-12** — Removed generated Vitest/Istanbul coverage reports (`packages/gui/coverage`, `packages/electron/coverage`) and the unused @vitest/coverage-v8 devDependency; `coverage/` is now gitignored.

## Architecture

```
┌─────────────────────────────────────────────────────┐
│                    Electron App                      │
├──────────────────────┬──────────────────────────────┤
│   Main Process       │   Renderer Process           │
│   (Electron)         │   (React + Vite)             │
│                      │                              │
│  ┌────────────────┐  │  ┌────────────────────────┐  │
│  │ IPC Handlers   │  │  │ React Components (MUI) │  │
│  │ - sessions     │◄─┼──┤ - ChatWindow           │  │
│  │ - messages     │  │  │ - Sidebar              │  │
│  │ - ai (stream)  │  │  │ - ChatInput            │  │
│  │ - files        │  │  │ - MessageBubble        │  │
│  │ - mcp          │  │  │ - SettingsPanel        │  │
│  │ - app          │  │  │ - StreamingIndicator   │  │
│  │                │  │  │ - AppBarModelSelector  │  │
│  └────────────────┘  │  │ - ErrorBoundary        │  │
│         ▲            │  └────────────────────────┘  │
│         │            │         ▲                    │
│  ┌────────────────┐  │  ┌────────────────────────┐  │
│  │ SQLite DB      │  │  │ Zustand Stores         │  │
│  │ (better-sqlite3)│ │  │ - chatStore            │  │
│  └────────────────┘  │  │ - sessionStore*        │  │
│                      │  │ - settingsStore        │  │
│                      │  │ - uiStore              │  │
└──────────────────────┴──────────────────────────────┘
          │
          ▼
┌─────────────────────────────────────────────────────┐
│        AI Endpoint (localhost:8000/v1)              │
│        OpenAI-compatible (MTPLX proxy)              │
└─────────────────────────────────────────────────────┘
```

\* `sessionStore` includes `pendingSessionId` for lazy session creation + `recoverInterruptedGenerations()` for crash recovery.

## Tech Stack

| Category | Technology | Version |
|----------|------------|---------|
| Framework | Electron | 32.x |
| Frontend | React | 18.x |
| UI Library | Material-UI (MUI) | 6.x |
| Build | electron-vite | 5.x |
| Dev Server | Vite | 5.x |
| State | Zustand | 5.x |
| Database | better-sqlite3 | 11.x |
| Language | TypeScript | 5.6.x |
| Package Manager | pnpm | workspaces |

## Project Structure

```
lrd-chat/
├── packages/
│   ├── electron/           # Main process + preload
│   │   ├── src/
│   │   │   ├── main.ts     # Entry point
│   │   │   ├── preload.ts  # contextBridge
│   │   │   ├── types.ts    # Core types
│   │   │   ├── ipc/        # IPC handlers
│   │   │   └── db/         # SQLite database
│   │   └── package.json
│   └── gui/                # Renderer (React app)
│       ├── src/
│       │   ├── main.tsx    # Entry point
│       │   ├── App.tsx     # Main app layout
│       │   ├── components/ # React components
│       │   ├── stores/     # Zustand stores
│       │   ├── hooks/      # Custom hooks
│       │   ├── types/      # GUI types
│       │   └── test/       # Test setup
│       └── package.json
├── electron.vite.config.ts # electron-vite config
├── dev.mjs                 # Dev script
└── package.json            # Root workspace
```

## Commands

| Command | Description |
|---------|-------------|
| `pnpm dev` | Run Vite + Electron (dev mode) |
| `pnpm build` | Build everything (electron-vite) |
| `pnpm build:release` | Generate/validate icons and compile for release |
| `pnpm package:platform` | Package the current platform with electron-builder |
| `pnpm icons:generate` | Generate PNG, ICO, and ICNS assets |
| `pnpm icons:validate` | Validate all tracked icon assets |
| `pnpm preview` | Preview build |
| `pnpm test` | Run all tests |
| `pnpm test:gui` | GUI unit tests |
| `pnpm test:electron` | Electron unit tests |
| `pnpm e2e` | E2E tests (Playwright) |
| `pnpm typecheck` | TypeScript type checking |
| `pnpm lint` | Lint all packages |

## Tests

- **Unit**: Vitest + Testing Library — 801 tests (565 GUI across 48 files: 34 components + root `App`, 5 stores, 3 hooks, 5 utils + 236 Electron: 15 IPC/DB/util files)
- **E2E**: Playwright (offline mock profile) — 10 test files, 95 tests (94 passing + 1 static skip, all mock-based)

See [docs/testing.md](docs/testing.md) for details.

See [docs/build-and-release.md](docs/build-and-release.md) for packaging, signing, and release procedures.

## License

MIT

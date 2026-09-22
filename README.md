# LRD Chat

**LRD Chat** — a local desktop AI chat client (Electron + React + MUI) that talks to an OpenAI- or Anthropic-compatible backend, with streaming responses, multiple concurrent sessions, background generation, file attachments, session categories and MCP tool support.

## Quick Start

```bash
pnpm install
pnpm dev      # Vite on :5173 + Electron
```

Point the app at your backend in Settings (gear icon); the default is `http://localhost:8000/v1`.

## Tech Stack

| Category | Technology | Version |
|----------|------------|---------|
| Framework | Electron | 43 |
| Frontend | React | 18 |
| UI Library | Material-UI (MUI) | 6 |
| Build | electron-vite / Vite | 5 / 5 |
| State | Zustand | 5 |
| Database | better-sqlite3 | 11 |
| Language | TypeScript | 5.6 (strict) |
| Tests | Vitest / Playwright | 2 / 1.60 |
| Runtime | Node (`.mise.toml`) / pnpm | 24 / 10 |

## Documentation

| Document | Contents |
|---|---|
| [AGENTS.md](AGENTS.md) | **Start here** — repo map, green gate, conventions, gotchas (also the canonical guide for coding agents) |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | Using the app: chat, sessions, settings, attachments, MCP servers |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, IPC, stores, database schema, AI integration, MCP subsystem |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Coding conventions — React, MUI, Zustand, TypeScript, Electron |
| [docs/TESTING.md](docs/TESTING.md) | Unit and E2E testing patterns |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Full command reference, debugging, troubleshooting |
| [docs/BUILD-AND-RELEASE.md](docs/BUILD-AND-RELEASE.md) | Packaging, signing, versioning, release |
| [packages/gui/COMPONENTS.md](packages/gui/COMPONENTS.md) | GUI component catalog by Atomic-Design tier |

## License

MIT

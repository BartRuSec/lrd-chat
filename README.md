# LRD Chat

A local desktop AI chat client built with Electron, React and MUI. It talks to any OpenAI-compatible or Anthropic-compatible backend and is designed for working with locally hosted models: streaming responses, multiple concurrent sessions, background generation, file attachments, session categories and [MCP](https://modelcontextprotocol.io) tool support.

## Why this exists

LRD Chat started as a side project next to `lrd-runtime-dock`. It was a playground for trying out local models and different agentic workflows against a real, daily-driven chat UI. It grew into a complete application, and in the end I decided to publish it.

## Features

- Streaming chat with OpenAI-compatible and Anthropic-compatible APIs (selectable **API type**)
- Many sessions at once, with generation continuing in the background and toast notifications
- Messages can be revised and regenerated; failed generations are recoverable
- File and pasted-image attachments, handed to the model or to MCP tools
- MCP servers (stdio and HTTP) with per-server connection status and tool use in chat
- Session categories with automatic classification via local embeddings
- Local SQLite storage — your history never leaves your machine
- macOS, Windows and Linux builds

See the [User Guide](docs/USER-GUIDE.md) for details.

## Requirements

- Node 24 (pinned in `.mise.toml`; `mise install` sets it up)
- pnpm 10
- An OpenAI- or Anthropic-compatible endpoint (for example a local inference server)

## Build & run

```bash
pnpm install
pnpm dev        # Vite on :5173 + Electron
pnpm build      # production build of main, preload and renderer
```

Packaging (output goes to `release/`):

```bash
pnpm package:platform   # current OS only
pnpm package:mac        # or :win / :linux; `pnpm package` builds all three
```

Quality gate — all of it must pass before a change is merged:

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm e2e        # Playwright specs against an offline mock profile (~2 min)
```

The full command reference is in [docs/COMMANDS.md](docs/COMMANDS.md).

## Configuring the endpoint

Open **Settings** (gear icon) and set the API endpoint, API type (OpenAI- or Anthropic-compatible) and, if needed, an API key. The default endpoint is `http://localhost:8000/v1`. Use **Test connection** to verify it.

## macOS note

The macOS builds are signed with a self-signed certificate and are **not notarized** (there is no Apple Developer account behind this project). On first launch Gatekeeper will refuse to open the app: right-click the app, choose **Open**, and confirm — or allow it under **System Settings → Privacy & Security**. Builds from the same release pipeline share one signing identity, so permissions you grant persist across updates.

## Documentation

| Document | Contents |
|---|---|
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | Using the app: chat, sessions, settings, attachments, MCP servers |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, IPC, stores, database schema, AI integration, MCP subsystem |
| [docs/COMMANDS.md](docs/COMMANDS.md) | Command reference, debugging, troubleshooting |
| [docs/CONVENTIONS.md](docs/CONVENTIONS.md) | Coding conventions — React, MUI, Zustand, TypeScript, Electron |
| [docs/TESTING.md](docs/TESTING.md) | Unit and E2E testing patterns |
| [docs/BUILD-AND-RELEASE.md](docs/BUILD-AND-RELEASE.md) | Packaging, signing, versioning, release, CI secrets |
| [packages/gui/COMPONENTS.md](packages/gui/COMPONENTS.md) | GUI component catalog by Atomic-Design tier |
| [AGENTS.md](AGENTS.md) | Repo map and conventions (also the guide for coding agents) |

## Contributing & branching

`develop` is the working branch; `main` holds releases (tagged `vX.Y.Z`). Open pull requests against `develop`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © BartRuSec. Bundled fonts (Inter, JetBrains Mono via `@fontsource`) are licensed under the SIL Open Font License 1.1.

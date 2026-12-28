# LRD Chat Commands

## Installation

```bash
pnpm install
```

## Development

| Command | Description |
|---------|-------------|
| `pnpm dev` | Run Vite + Electron (dev mode with hot reload via dev.mjs) |
| `pnpm build` | Build everything (electron-vite: main + preload + renderer) |
| `pnpm preview` | Preview build (electron-vite preview) |

## Testing

| Command | Description |
|---------|-------------|
| `pnpm test` | All tests (unit + E2E) |
| `pnpm test:gui` | GUI unit tests (Vitest) |
| `pnpm test:electron` | Electron unit tests (Vitest) |
| `pnpm e2e` | E2E tests (Playwright, single offline mock profile) |
| `pnpm e2e:gui` | E2E GUI tests (alias) |
| `pnpm --filter @lrd-chat/gui e2e:ui` | Playwright UI mode |

## Code Quality

| Command | Description |
|---------|-------------|
| `pnpm typecheck` | TypeScript type checking (all packages) |
| `pnpm typecheck:gui` | TypeScript check GUI |
| `pnpm typecheck:electron` | TypeScript check Electron |
| `pnpm lint` | Linting all packages |

## Versioning & Packaging

| Command | Description |
|---------|-------------|
| `pnpm version:bump <patch\|minor\|major>` | Bump version in all package.jsons, run the release gate, commit, and tag locally (see [BUILD-AND-RELEASE.md](BUILD-AND-RELEASE.md#versioning-and-tags)) |
| `pnpm package` | Package all targets (macOS, Windows, Linux) |
| `pnpm package:mac` | Package macOS only (`.dmg`, `.zip`) |
| `pnpm package:win` | Package Windows only (`.exe` nsis + portable) |
| `pnpm package:linux` | Package Linux only (`.AppImage`, `.deb`) |
| `pnpm package:platform` | Package the current host platform only |

## Sub-packages

```bash
# GUI
pnpm --filter @lrd-chat/gui test
pnpm --filter @lrd-chat/gui test:watch
pnpm --filter @lrd-chat/gui lint
pnpm --filter @lrd-chat/gui typecheck
pnpm --filter @lrd-chat/gui e2e
pnpm --filter @lrd-chat/gui e2e:ui

# Electron
pnpm --filter @lrd-chat/electron test
pnpm --filter @lrd-chat/electron typecheck
```

## Build Outputs

| Output | Path | Description |
|--------|------|-------------|
| Main | `dist/main/main.js` | Bundled main process (CJS) |
| Preload | `dist/preload/preload.js` | Bundled preload (CJS) |
| Renderer | `dist/renderer/` | Bundled React app (JS + HTML) |

## Debugging

```bash
# DevTools in Electron
pnpm dev  # DevTools open automatically in dev mode

# CDP (Chrome DevTools Protocol)
# Port 9222 by default
node check-electron.cjs  # Check window.electron via CDP

# Launch Electron with CDP manually — from the repo root, as `.` (reads
# package.json's "main" field). Passing a bare script path instead (e.g.
# `electron dist/main/main.js`) skips package.json entirely, so
# app.getName()/app.getPath('userData') fall back to the Electron default
# ("Electron") instead of this app's productName.
npx electron . --remote-debugging-port=9222
```

## Environment

| Variable | Description | Default |
|----------|-------------|---------|
| `VITE_DEV_SERVER_URL` | Vite dev server URL | `http://localhost:5173` |
| `DEFAULT_API_ENDPOINT` | AI endpoint (OpenAI-compatible) | `http://localhost:8000/v1` |

## AI Endpoint

The default AI endpoint is `http://localhost:8000/v1` (OpenAI-compatible; Anthropic-compatible is selectable via the **API type** setting). This is configured in:
- `packages/shared/src/constants.ts` — `DEFAULT_API_ENDPOINT`
- `packages/electron/src/ai/ai.probes.ts` / `ai.request.ts` — `DEFAULT_API_ENDPOINT`

Users can override via Settings → API Endpoint. The **API type** (OpenAI / Anthropic) is selectable in Settings too; see the [User Guide](USER-GUIDE.md#settings).

## Troubleshooting

### Port 5173 in use

```bash
lsof -ti :5173 | xargs kill -9
pnpm dev
```

### Electron not starting

```bash
# Check if build is up to date
pnpm build
pnpm dev
```

### Preload not working

```bash
# Check webPreferences in main.ts (sandbox must be true)
# Check if preload exists
ls -la out/preload/preload.js
```

### TypeScript errors

```bash
pnpm typecheck  # Full error list
pnpm typecheck:gui  # GUI only
```

### AI endpoint unreachable

```bash
# Check if endpoint is running
curl http://localhost:8000/v1/models

# If endpoint is down, update Settings → API Endpoint to a working endpoint
# or start the AI service (e.g., a local OpenAI-compatible server)
```

### Thinking-model timeout (30-second limit)

When using "thinking" models (DeepSeek, o-series) with long initial latency, the 30-second timeout in `sendMessage` may fire before any content is produced. This is expected behavior — select non-thinking models (Qwen, Llama) for faster responses.

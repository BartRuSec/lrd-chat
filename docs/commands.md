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
| `pnpm --filter lrd-chat-gui e2e:ui` | Playwright UI mode |

## Code Quality

| Command | Description |
|---------|-------------|
| `pnpm typecheck` | TypeScript type checking (all packages) |
| `pnpm typecheck:gui` | TypeScript check GUI |
| `pnpm typecheck:electron` | TypeScript check Electron |
| `pnpm lint` | Linting all packages |

## Sub-packages

```bash
# GUI
pnpm --filter lrd-chat-gui test
pnpm --filter lrd-chat-gui test:watch
pnpm --filter lrd-chat-gui lint
pnpm --filter lrd-chat-gui typecheck
pnpm --filter lrd-chat-gui e2e
pnpm --filter lrd-chat-gui e2e:ui

# Electron
pnpm --filter lrd-chat-electron test
pnpm --filter lrd-chat-electron typecheck
```

## Build Outputs

| Output | Path | Description |
|--------|------|-------------|
| Main | `out/main/main.js` | Bundled main process (CJS) |
| Preload | `out/preload/preload.js` | Bundled preload (CJS) |
| Renderer | `dist/` | Bundled React app (JS + HTML) |

## Debugging

```bash
# DevTools in Electron
pnpm dev  # DevTools open automatically in dev mode

# CDP (Chrome DevTools Protocol)
# Port 9222 by default
node check-electron.cjs  # Check window.electron via CDP

# Launch Electron with CDP manually
npx electron out/main/main.js --remote-debugging-port=9222
```

## Environment

| Variable | Description | Default |
|----------|-------------|---------|
| `VITE_DEV_SERVER_URL` | Vite dev server URL | `http://localhost:5173` |
| `DEFAULT_API_ENDPOINT` | AI endpoint (OpenAI-compatible) | `http://localhost:8000/v1` |

## AI Endpoint

The default AI endpoint is `http://localhost:8000/v1` (OpenAI-compatible, currently MTPLX proxy). This is configured in:
- `packages/shared/src/constants.ts` — `DEFAULT_API_ENDPOINT`
- `packages/electron/src/ipc/ai.ts` — `DEFAULT_API_ENDPOINT`

Users can override via Settings → API Endpoint. The **API type** (OpenAI / Anthropic) is selectable in Settings too; see the [User Guide](user-guide.md#settings).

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
# Check sandbox: false in main.ts
# Check if preload exists
ls -la out/preload/preload.js
```

### TypeScript errors

```bash
pnpm typecheck  # Full error list
pnpm typecheck:gui  # GUI only
```

### `packages/shared` alias not found

The `@lrdchat` alias in vite configs points to `packages/shared/src` which does not exist. Types are duplicated between `packages/electron/src/types.ts` and `packages/gui/src/types/index.ts`. This is a known issue — the alias resolves at build time but the directory is missing.

### AI endpoint unreachable

```bash
# Check if endpoint is running
curl http://localhost:8000/v1/models

# If endpoint is down, update Settings → API Endpoint to a working endpoint
# or start the AI service (e.g., MTPLX proxy)
```

### Thinking-model timeout (30-second limit)

When using "thinking" models (DeepSeek, o-series) with long initial latency, the 30-second timeout in `sendMessage` may fire before any content is produced. This is expected behavior — select non-thinking models (Qwen, Llama) for faster responses.

# E2E Testing with Playwright (Mock Profile)

## Overview

LRD Chat's E2E suite is a **single, fully-offline mock profile**. Every spec injects a deterministic in-page `window.electron` mock (no live AI backend, no Electron CDP, no SQLite, no build step) and runs against the Vite dev server. The mock simulates the full IPC bridge surface and returns a **deterministic canned AI response** on every stream, so the suite is 0-flaky and runs in ~2 minutes.

| Property | Value |
|---|---|
| Profile | single `mock` project (`playwright.config.ts`) |
| Backend | none (deterministic in-page mock) |
| Electron CDP | none |
| SQLite | none |
| Build step | none |
| Concurrency | `--workers=3` (CLI) + `fullyParallel: true` |
| Result | 85 pass / 1 skip / 0 flaky — ~2.0 min, 3 workers, 3 consecutive runs |

Run it with:

```bash
pnpm e2e   # = playwright test --project=mock --workers=3
```

## The Shared Deterministic Mock

All specs import one shared mock — `packages/gui/e2e/helpers/mock-electron.ts` (single source of truth). It simulates the full IPC surface: session/message CRUD (persisted to `localStorage`), deterministic canned streaming (`thinking` → chunks → done), every `on*` subscription, MCP connect rules, and model-list / test-connection flags.

Exported constants:

| Export | Use |
|---|---|
| `MOCK_ELECTRON_SCRIPT` | The injected `window.electron` implementation (injected via `page.addInitScript`) |
| `CANNED_RESPONSE` | The canned AI response every stream resolves to; specs assert against it |
| `DEAD_ENDPOINT` | Endpoint that fails like a dead backend (ECONNREFUSED) |
| `DEFAULT_ENDPOINT` | Default AI endpoint (`http://localhost:8000/v1`) |
| `TOOL_LOOP_TRIGGER` | User-message substring that triggers the MCP tool-loop scene |

Mock timing: thinking at 100 ms, first chunk at 300 ms, then one char every 20 ms (68-char canned response ≈ 1.7 s total). Specs override behavior per-scene via scene hooks set on the mock object (e.g. `__mockAiResponse`, `__models`, `__modelsReject`, `__deadEndpoints`, `__timeOffset`).

## Configuration

`packages/gui/playwright.config.ts` defines a single `mock` project with `fullyParallel: true`. Concurrency is driven from the CLI `--workers` flag (see `packages/gui/package.json`). The web server is **Vite-only** (`npx vite --port 5173 --strictPort`) — no Electron.

```typescript
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: true,
  retries: 0,
  timeout: 120000,
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    actionTimeout: 10000,
    navigationTimeout: 15000,
  },
  webServer: {
    command: 'npx vite --port 5173 --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 60000,
    stdout: 'pipe',
  },
  projects: [{ name: 'mock', fullyParallel: true, use: { ...devices['Desktop Mac'] } }],
  reporter: ['list', ['json', { outputFile: 'test-results/e2e-report.json' }]],
})
```

The `e2e` script in `packages/gui/package.json` selects the profile and workers:

```json
"e2e": "playwright test --project=mock --workers=3"
```

## Running

| Command | Description |
|---|---|
| `pnpm e2e` | Run the mock profile (parallel, 3 workers) |
| `pnpm --filter lrd-chat-gui e2e:ui` | Playwright UI mode (interactive, no build) |

The Vite dev server is started automatically by the `webServer` config — no manual setup, no build.

## Test Files

| Spec | File | Tests | Covers |
|---|---|---|---|
| App Load | `app.spec.ts` | 19 | Session creation, messaging, thinking state, auto-rename, session lifecycle, per-request model header |
| Attachments | `attachments.spec.ts` | 7 | File attachment flow end-to-end (pending chips, send with attachment, path exposure) |
| Stream Control | `stream-control.spec.ts` | 10 | Stop streaming, streaming indicator, background generation toast, sidebar badge, inline title editing, send button lifecycle |
| Session Reliability | `session-reliability.spec.ts` | 8 | Delete sessions, message isolation, background generation switching |
| MCP | `mcp.spec.ts` | 13 | MCP server connect/disconnect, tool invocation during chat |
| Electron IPC | `electron-ipc.spec.ts` | 10 | Full AI conversation flow, session lifecycle, concurrent sessions, per-session abort, restart recovery, error attribution |
| MCP IPC | `mcp-ipc.spec.ts` | 9 | MCP tool-calling round-trip through the mock |
| Chat History Window | `chat-history-window.spec.ts` | 3 | Full-history regression, moving-window trim, UI states |
| Settings | `settings.spec.ts` | 9 | Endpoint reachability, blur-autosave, gating, test connection |
| Model Selector | `model-selector.spec.ts` | 6 (+1 static skip) | Model selector states (connected/connecting/disconnected); unreachable-state test is the sole static skip |

The 1 skipped test — `model-selector.spec.ts` "model selector disabled when LM Studio is unreachable" — is a **pre-existing static skip** (Playwright init-script ordering makes it unreliable). It is the sole skip in the suite.

## Assertions Against the Canned Response

Because every stream resolves to `CANNED_RESPONSE`, specs assert deterministically:

```typescript
import { CANNED_RESPONSE, MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

// rapid clicks → exactly CANNED_RESPONSE
expect(bubbleContent).toBe(CANNED_RESPONSE);
// partial content → startsWith(CANNED_RESPONSE)
expect(partial).toBe(CANNED_RESPONSE.startsWith(partial));
// chat-history → assistant message equals CANNED_RESPONSE
expect(m.content).toBe(CANNED_RESPONSE);
```

## CDP Debugging (manual, not part of the suite)

The suite no longer uses CDP, but CDP is still useful for debugging a running Electron manually. Launch with `--remote-debugging-port=9222` and inspect `http://localhost:9222/json/list`. See [docs/commands.md](commands.md#debugging).

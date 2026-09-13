# Testing in LRD Chat

## Overview

The project uses two testing frameworks:
- **Vitest** — Unit tests (components, stores, hooks, IPC)
- **Playwright** — E2E tests (full flow in Electron)

## Endpoint Convention

The app's default API endpoint is `http://localhost:8000/v1` (`DEFAULT_API_ENDPOINT` in `packages/shared/src/constants.ts` and `packages/electron/src/ipc/ai.ts`). This is an OpenAI-compatible endpoint (currently the MTPLX proxy, model `mtplx-qwen38-27b-optimized-quality`). The E2E real-IPC gate probes `http://localhost:8000/v1/models`.

> **Note:** LM Studio on `:1234` may also be present in some environments (the Tester's audit confirmed `http://localhost:1234/v1/models` returning HTTP 200). The codebase endpoints (`DEFAULT_API_ENDPOINT`, `LM_STUDIO_ENDPOINT` in E2E specs) point at `:8000` only. E2E real-IPC tests are gated exclusively on `:8000`; LM Studio on `:1234` does not affect test execution.

## Unit Tests (Vitest)

### Configuration

**GUI** (`packages/gui/vitest.config.ts`):
```typescript
export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['**/e2e/**'],
  },
})
```

**Electron** (`packages/electron/vitest.config.ts`):
```typescript
export default defineConfig({
  test: {
    globals: true,
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
  },
})
```

### Test Setup

`packages/gui/src/test/setup.ts`:
```typescript
import '@testing-library/jest-dom/vitest';

// Mock localStorage for Zustand persist
const localStorageMock = {
  getItem: vi.fn(),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
};
Object.defineProperty(window, 'localStorage', { value: localStorageMock });
```

### Component Tests (9 files, 92 tests)

| Component | File | Tests |
|-----------|------|-------|
| `App` | `App.test.tsx` | **6 tests** — Settings gear `IconButton` rendered, clicking it calls `openSettings`, `Dialog` renders `SettingsPanel` only when `settingsOpen` is true, clicking while open calls `closeSettings`, **`checkBackendConnection` invoked on mount** (startup auto-attempt) |
| `ChatWindow` | `ChatWindow.test.tsx` | render, messages display, streaming, toast click, stop generation, **background response ready indicator**, **handleToastClick cleanup**, **handleToastClick bail when fresh store toast is null** (stale closure guard), **F-12: generating in background indicator** |
| `ChatInput` | `ChatInput.test.tsx` | submit click, file upload, textarea input, **stop button**, **textarea stays enabled during streaming**, **Enter does not send while streaming**, **send/stop button toggle** |
| `Sidebar` | `Sidebar.test.tsx` | session list, create session, delete confirmation, **inline title editing**, **generating badge** (active vs background distinction), **pending response badge**, **deleteSession before clearChat order**, **handleNewChat error when electron undefined**, **at most one generating badge per session** (mutual exclusion), **error snackbar when electron undefined** |
| `MessageBubble` | `MessageBubble.test.tsx` | **11 tests** — user styling, assistant styling, content, streaming cursor, **system message rendering** (`⏹ Generation stopped` marker), **per-request model in header** (served model shown; configured-model fallback; "Assistant" terminal fallback) |
| `ModelSelector` | `ModelSelector.test.tsx` | renders autocomplete, selects model, empty state, **model loading states** |
| `AppBarModelSelector` | `AppBarModelSelector.test.tsx` | **23 tests** — store-driven **3-state gating** (connected → enabled + populated, connecting → "Connecting…", disconnected → hint + **Open Settings** + **Retry** buttons + disabled selector), **Open Settings** triggers `uiStore.openSettings`, **Retry** triggers `checkBackendConnection`, connected-but-empty ("No models available"), ownedBy/Active chips, selection (model switching, no-op on same model, switch error → `onSwitchError`), keyboard accessibility |
| `SettingsPanel` | `SettingsPanel.test.tsx` | **12 tests** — renders form (endpoint, API key, Test connection, model, prompt, temperature, tokens), **Save button removed; Reset remains**, **blur valid endpoint saves immediately** (no `aria-invalid`), **blur invalid endpoint / maxTokens blocks save + red border** (`aria-invalid="true"`), **both-valid blur saves all guarded fields** (endpoint, apiKey, systemPrompt, maxTokens), **reset clears error flags**, **invalid endpoint does not trigger endpoint-switch reset**, changes color skin |
| `StreamingIndicator` | `StreamingIndicator.test.tsx` | **thinking**, **generating**, **backgroundGenerating**, **idle (hidden)**, **priority order**, **four-state rendering** |

**Pattern**:
```typescript
import { render, screen, fireEvent } from '@testing-library/react';
import { MessageBubble } from './MessageBubble';

describe('MessageBubble', () => {
  it('renders user message', () => {
    render(<MessageBubble message={mockUserMessage} />);
    expect(screen.getByText('Hello')).toBeInTheDocument();
  });
  
  it('shows streaming indicator', () => {
    render(<MessageBubble message={mockMessage} isStreaming />);
    expect(screen.getByTestId('streaming-indicator')).toBeInTheDocument();
  });
});
```

### Store Tests (4 files, 113 tests)

| Store | File | Tests |
|-------|------|-------|
| `chatStore` | `chatStore.test.ts` | **65 tests** — loadMessages, addMessage, sendMessage (deferred session creation, title generation, pending promotion), **per-session AbortControllers → `generatingSessions` Map**, **stopGeneration**, **abortSession**, **handleStreamChunk/Done/Error helpers**, **pendingResponses cleanup**, **background generation toast**, **abort guard**, **direct DB writes for background sessions**, **fresh activeSessionId on each stream callback** (stale closure fix), **stopGeneration null check for window.electron**, **`targetSessionId` per-send listener filter** (Deviation 6), **`Promise.race` completion path** ('done' \| 'error' \| 'aborted'), **`autoResolveIndicators` pure function** (TTL check), **backend-drop re-check** (fire-and-forget `checkBackendConnection` on `handleStreamError`), **per-request model persistence** (stream-done `model` persisted on the assistant message; abort-partial falls back to configured model / `DEFAULT_MODEL`) |
| `sessionStore` | `sessionStore.test.ts` | loadSessions, createSession (deferred), deleteSession, renameSession, switchSession, pendingSessionId lifecycle, **deleteSession cleanup of pendingResponses**, **session recovery edge cases** (renamed session recovery, active session ID preservation, mixed orphan+normal detection), **`recoverInterruptedGenerations` concurrency (R-1 regression)**: copy-semantics db mock (`.slice()` + 5 ms async delay), concurrent double-invocation → exactly ONE marker + `addMessage` ×1, sequential double-run → exactly one marker (sequential idempotency preserved) |
| `uiStore` | `uiStore.test.ts` | **6 tests** — default state, toggleSidebar, setTheme, **`settingsOpen` defaults to false**, **`openSettings()` → true**, **`closeSettings()` → false** |
| `settingsStore` | `settingsStore.test.ts` | **22 tests** — defaults (incl. `apiType` = 'openai'), updateSetting, update apiEndpoint, **`apiType` persists** and is included in `partialize`, **`checkBackendConnection()`** (tests: `connectionStatus` default 'disconnected', connected on `getAvailableModels` resolve, disconnected on reject / no `window.electron` / invalid URL (no IPC call), stale-response guard incl. `apiType`), **`switchModel()` is a synchronous setter (no load/unload IPC)**, **`resetForEndpointSwitch()` resets `connectionStatus`**, **`partialize`** (seven real settings only; transient fields excluded) |

**Pattern**:
```typescript
import { renderHook, act } from '@testing-library/react';
import { useChatStore } from './chatStore';

describe('chatStore', () => {
  it('adds message', () => {
    const { result } = renderHook(() => useChatStore());
    
    act(() => {
      result.current.addMessage({ id: '1', content: 'Hi' });
    });
    
    expect(result.current.messages).toHaveLength(1);
  });
});
```

### Stale Closure Fix — Testing Fresh State Reads

The `sendMessage()` method in `chatStore` was fixed to read `activeSessionId` fresh from `useSessionStore.getState()` on each stream callback invocation. This is enforced via a **per-send listener filter** (`targetSessionId`) — each event listener checks `data.sessionId !== targetSessionId` and returns early, ensuring that a single shared event channel (e.g., `onStreamChunk`) only invokes the listener for its own request.

Tests verify this by:

1. Setting up a generating session (`generatingSessions: Map { sessionIdA: { abortController, startedAt } }`)
2. Setting `activeSessionId` to a different value in `sessionStore`
3. Verifying that stream callbacks route to the correct session (background, not active)

**Pattern**:
```typescript
describe('Per-Session Listener Filter', () => {
  it('routes chunks to background sessions when user switches sessions', () => {
    // Setup: Session A is generating
    useChatStore.setState({ generatingSessions: new Map([['session-a', { abortController: new AbortController(), startedAt: Date.now() }]]) });
    // Switch: activeSessionId is now Session B
    useSessionStore.setState({ activeSessionId: 'session-b' });
    
    // Trigger chunk callback (simulating electron.onStreamChunk)
    // The listener checks data.sessionId !== targetSessionId → early return
    // handleStreamChunk sees sessionId ('session-a') !== activeSessionId ('session-b')
    // → routes to background, NOT streamingText
    
    expect(useChatStore.getState().pendingResponses).toContain('session-a');
    expect(useChatStore.getState().streamingText).toBe('');
  });
});
```

**Key point**: Tests must set `activeSessionId` via `useSessionStore.setState()` (not just modify the mock return value) because the callbacks now call `useSessionStore.getState()` directly. The `targetSessionId` filter is set once per `sendMessage()` call and captured in the closure of each listener.

### Hook Tests (3 files, 20 tests)

| Hook | File | Tests |
|------|------|-------|
| `useSessions` | `useSessions.test.ts` | **11 tests** — filtered displayedSessions, pending session filtering, **generatingSessionId selector**, **backgroundStreamingSessions selector**, **backgroundErrorSessions selector**, **hasPendingResponse() memoized helper**, **isSessionGenerating() memoized helper**, **filter includes active "New Chat" session**, **filter with multiple mixed sessions** |
| `useSettings` | `useSettings.test.ts` | **5 tests** — field passthrough from `settingsStore` incl. `apiKey`, **`connectionStatus`**, **`checkBackendConnection`** |
| `useAutoResolveIndicators` | `useAutoResolveIndicators.test.ts` | **auto-resolves pending indicators after TTL** (5 min), **ignores fresh responses**, **cleans up stale entries**, **interval cleanup on unmount**, **multiple sessions with staggered timestamps** |

**Pattern**:
```typescript
import { renderHook } from '@testing-library/react';
import { useSessions } from './useSessions';

describe('useSessions Hook', () => {
  it('should filter out pending "New Chat" sessions', () => {
    const { result } = renderHook(() => useSessions());
    expect(result.current.sessions).not.toContain(pendingSession);
  });
});
```

### IPC Tests (2 files, 19 tests)

| Handler | File | Tests |
|---------|------|-------|
| `ai.ts` | `ai.test.ts` | **21 tests** — getModels (**type-aware auth**: `x-api-key` for Anthropic, `Bearer` for OpenAI), streamMessage (**Anthropic `/v1/messages`** path + OpenAI path, SSE simulation, reasoning/thinking/content separation, non-default endpoint, auth header on stream), `ai:generateTitle` (endpoint + auth header), `testConnection` (`ok`/`compatible` / `not-compatible` / `unreachable` / `auth-required` / `invalid-url`; a single `GET /models` — the model-load probe was removed), `ai:stream-done` model field (backend echo / requested / DEFAULT_MODEL fallback) |
| `sessions.ts` | `sessions.test.ts` | **3 tests** — createSession, deleteSession, renameSession |

**Note:** The IPC layer exposes 25 channels (see `docs/architecture.md#ipc-bridge`). Only AI and session handlers have dedicated unit tests; database handlers are exercised through the store tests and E2E tests.

**Pattern**:
```typescript
import { vi } from 'vitest';
import { registerSessionHandlers } from './sessions';

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

describe('sessions', () => {
  it('registers session:create handler', () => {
    registerSessionHandlers();
    expect(ipcMain.handle).toHaveBeenCalledWith('session:create', expect.any(Function));
  });
});
```

## E2E Tests (Playwright)

### Configuration

`packages/gui/playwright.config.ts`:
```typescript
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 120000,
  use: {
    baseURL: 'http://localhost:5173',
  },
  webServer: {
    command: 'pnpm dev',
    url: 'http://localhost:5173',
    reuseExisting: true,
    timeout: 60000,
    stdout: 'pipe',
  },
  projects: [
    {
      name: 'Desktop Mac',
      use: { ...devices['Desktop Mac'] },
    },
  ],
})
```

**Note:** The `webServer` config auto-starts the Vite dev server before running E2E tests. You do NOT need to manually start the dev server. Playwright will start it, wait for it to be ready, run the tests, then shut it down.

### E2E Tests (7 files, 70 tests)

LRD Chat has TWO types of E2E tests:

#### Type 1: Mock-based E2E (54 tests — PRIMARY)

These tests inject a mock `window.electron` object and run against the Vite dev server. They are the main E2E test suite.

| Test | File | Tests | Description |
|------|------|-------|-------------|
| App Load | `app.spec.ts` | 17 | App loads, session creation, messaging, thinking state, auto-rename, session lifecycle, **per-request model header** (mock stream-done emits `model: 'mock-model'` → header shows it) |
| Stream Control | `stream-control.spec.ts` | 10 | **Stop streaming** (abortStream IPC, partial response preserved), **streaming indicator** (Loading... → Generating...), **background generation toast** (session switch → toast → click → switch + message), **sidebar generating badge** (SyncAltIcon), **inline title editing** (click → TextField → blur → rename), **send button disabled/enabled lifecycle** |
| Session Reliability | `session-reliability.spec.ts` | 8 | Delete sessions, message isolation, background generation session switching |
| Model Selector | `model-selector.spec.ts` | 9 | Selector renders on AppBar, dropdown shows models with ownedBy chips, selecting different model triggers switch, selecting same model is no-op, error state on switch failure, model list refreshes on model events, selected model persists after reload, selector disabled during switch, **1 skipped** (unreachable state — init script ordering limitation) |
| Chat History Window | `chat-history-window.spec.ts` | 3 | **Full-history regression** (turn-2 payload = `[system, u1, a1, u2]`), **moving-window trim** (robust invariants: length < full history, system first, turn-1 absent — exact count avoided as brittle), **UI states** (Generating... indicator, assistant bubble, one stream call per send) |
| Settings | `settings.spec.ts` | 9 | Settings **reachability** (gear icon → `Dialog` with endpoint/key/Test connection), **blur valid endpoint autosaves** (Save button gone; no error), **invalid endpoint on blur → red border, no save**, **gating** (not-connected: hint + **Open Settings**/**Retry** + disabled selector; connected: enabled + populated; **Retry** transitions to connected), **Test connection** pass/fail |

#### Type 2: Real IPC E2E (13 tests — INTEGRATION)

These tests spawn a real Electron process and connect via CDP to test the actual IPC bridge with a live AI endpoint.

| Test | File | Tests | Description |
|------|------|-------|-------------|
| IPC Bridge | `electron-ipc.spec.ts` | 14 | Full AI conversation flow ×2 (create → send → receive → delete), full lifecycle (create → message → recover → delete), multiple concurrent sessions, per-session abort, restart mid-generation, error attribution (dead endpoint), invalid session ID (**always runs — the only real-IPC test not gated on the backend**), **multi-message history payload** (4-message array round-trips through real IPC + live endpoint), **empty messages array → `ai:stream-error`** (no fetch), **3 connection-gate tests** (live backend → selector connected + populated; dead endpoint via describe-level `DEAD_ENDPOINT` → not-connected hint + disabled selector; retry after endpoint restored → transitions to connected), **real AI endpoint gate** (probes `http://localhost:8000/v1/models`; the other 13 tests runtime-skip when unavailable), **per-request model header** (gated — persists `messages.model` + header render when a live backend is up) |

**Requirements for real IPC tests:**
- A live AI endpoint must be running at `http://localhost:8000/v1` (OpenAI-compatible)
- The endpoint must respond to `GET /v1/models` with a valid model list
- Tests auto-skip if the endpoint is unavailable

**Pattern** (mock-based E2E — `app.spec.ts` injects mock `window.electron`):
```typescript
import { test, expect } from '@playwright/test';

const MOCK_ELECTRON_SCRIPT = `
window.electron = {
  createSession(name, model) { return Promise.resolve({ id: '1', name }); },
  streamMessage(sessionId, messages, apiEndpoint) { /* simulate chunks (echo last user message) */ },
  onStreamChunk(cb) { /* store callback */ },
  onStreamDone(cb) { /* store callback */ },
};
`;

test('app loads and shows empty state', async ({ page }) => {
  await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
  await page.goto('/');
  expect(await page.evaluate(() => document.body.innerText)).toContain('LRD Chat');
});
```

**Pattern** (real IPC E2E — `electron-ipc.spec.ts` uses real Electron via CDP):
```typescript
import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';

test('preload script loads and exposes window.electron', async () => {
  // Launch Electron with --remote-debugging-port=9222
  // Connect via CDP WebSocket, evaluate typeof window.electron
  expect(electronType).toBe('object');
});
```

### Model Selector E2E Test Patterns

The `model-selector.spec.ts` tests follow the mock injection pattern with additional scenarios:

**Mock injection with custom behaviors:**
```typescript
// Default mock — returns 3 models
const MOCK_ELECTRON_SCRIPT = `window.electron = { ... }`;

// Injection: page.addInitScript({ content: MOCK_ELECTRON_SCRIPT }) in beforeEach
```

**Key patterns specific to model selector tests:**
- **Persistence test** — `page.reload()` + verify `selectedModel` restored from localStorage (Zustand persist middleware)
- **Locator strategy** — `getByRole('combobox', { name: 'Select model' })`, `getByRole('option')`, `getByRole('progressbar')`
- **Known limitation** — unreachable state test skipped due to init script ordering (mock `getAvailableModels` rejection not reliably delivered)

### Session Lifecycle Tests

New comprehensive test suite covering all session lifecycle scenarios. 16 new tests added (13 E2E + 3 unit).

#### E2E Tests (13 tests — 4 passing, 9 skipped)

| Test File | New Tests | Passing | Skipped | Description |
|-----------|-----------|---------|---------|-------------|
| `app.spec.ts` | 7 | 2 | 5 | Session lifecycle: auto-creation timing, rapid "+" clicks, delete→recreate, concurrent race, session count stability, switch during generation, multi-session isolation |
| `session-reliability.spec.ts` | 4 | 1 | 3 | Reload/recovery: reload recovery, mid-creation recovery, auto-persistence, delete→no-chats, response during generation |
| `electron-ipc.spec.ts` | 2 | 1 | 1 | Real IPC: full lifecycle (create→message→recover→delete), multiple concurrent sessions with real AI endpoint |

**Why tests are skipped:**

| Reason | Count | Files |
|--------|-------|-------|
| Mock persistence gap — `window.electron` mock doesn't persist across `page.reload()` | 3 | `session-reliability.spec.ts` |
| Mock rendering gap — mock's `createSession()` doesn't trigger store re-renders for "+" clicks | 6 | `app.spec.ts`, `session-reliability.spec.ts` |
| CDP connection issue | 1 | `electron-ipc.spec.ts` |

**Real IPC tests cover skipped scenarios** — The 2 real IPC tests in `electron-ipc.spec.ts` use a real Electron process with real DB persistence, properly covering session creation, switching, isolation, and reload recovery.

**Key patterns:**
- **Semantic locators** — `getByRole('button', { name: 'Add' })`, `getByText('New Chat')`, `getByRole('textbox', { name: 'Type a message...' })`
- **Explicit assertions** — `await expect(locator).toBeVisible({ timeout: 5000 })` instead of `waitForTimeout()`
- **Race condition handling** — `await Promise.all([addBtn.click(), textarea.press('Enter')])` for concurrent actions

#### Unit Tests (3 tests — 3 passing)

| Test File | Tests | Description |
|-----------|-------|-------------|
| `sessionStore.test.ts` | 3 | **Session Recovery Edge Cases**: renamed session recovery, active session ID preservation, mixed orphan+normal session detection |

**Pattern:**
```typescript
describe('Session Recovery Edge Cases', () => {
  it('recovers renamed session after reload', () => {
    vi.mocked(window.electron).getSessions.mockResolvedValue([
      { id: '1', name: 'Renamed Chat' },
    ]);
    renderHook(() => useSessionStore());
    // Assertions on store state
  });
});
```

## CDP (Chrome DevTools Protocol)

E2E tests use CDP for communication with Electron:
- **DevTools WebSocket** for execution in renderer
- **Runtime.evaluate** for executing code in page context
- **CDP pages** for listing open pages

```typescript
import { WebSocket } from 'ws';

const ws = new WebSocket('ws://localhost:9222/devtools/page/XXX');
ws.send(JSON.stringify({
  id: 1,
  method: 'Runtime.evaluate',
  params: { expression: 'typeof window.electron' }
}));
```

## Running Tests

### All tests

```bash
pnpm test
```

### GUI only

```bash
pnpm test:gui
```

### Electron only

```bash
pnpm test:electron
```

### Watch mode

```bash
pnpm --filter lrd-chat-gui test:watch
```

### E2E only

```bash
pnpm e2e
pnpm e2e:gui
```

**Wall time:** a full run takes **~6+ minutes** (Electron launch, per-test CDP connections, 30–75 s stream polls). Allow a generous timeout when running it from a shell tool — note that on some tools the `timeout` argument is in **milliseconds** (e.g. `1500000` = 25 min). A prematurely killed run was once misread as a backend/harness failure; if real-IPC tests appear to "time out", verify the backend first (`curl http://localhost:8000/v1/models`) and re-run with a proper budget.

### E2E UI mode

```bash
pnpm --filter lrd-chat-gui e2e:ui
```

## Coverage

| Category | Files | Tests | Framework |
|----------|-------|-------|-----------|
| Components | 9 | 92 | Vitest + Testing Library |
| Stores | 4 | 113 | Vitest + renderHook |
| Hooks | 3 | 20 | Vitest + renderHook |
| IPC handlers (Electron) | 2 | 19 | Vitest + vi.mock |
| Utils | 3 | 40 | Vitest (incl. `messageWindow.ts` — token estimation, budget, context window; `endpoint.ts`; `naming.ts`) |
| E2E | 7 | 70 (1 static skip) | Playwright + CDP (56 mock-based incl. `settings.spec.ts` + 14 real IPC incl. 3 connection-gate tests) |
| **Total** | **28** | **287 unit (268 GUI + 19 Electron) + 70 E2E** | |

## Mocking

### Vitest

- **vi.mock()** for mocking modules
- **vi.fn()** for spies/mock functions
- **vi.spyOn()** for spying on methods

```typescript
vi.mock('../db/client', () => ({
  addMessage: vi.fn().mockResolvedValue({ id: '1', content: 'Hi' }),
  getMessages: vi.fn().mockResolvedValue([]),
}));
```

### Fake Timers for Polling Loop Tests

The `sendMessage` method in `chatStore` uses a `Promise.race` between `completionPromise` and `abortPromise` for event-driven completion. The `AbortSignal` is wrapped in a real Promise because it is not itself a Promise.

The race resolves to one of three outcomes:
1. `'aborted'` — user clicked stop or `abortSession` was called
2. `'done'` — stream completion callback fired (set synchronously in `onStreamDone`)
3. `'error'` — stream error callback fired (set synchronously in `onStreamError`)

```typescript
describe('Deferred Session Creation', () => {
  it('promotes pending session to active after AI response', async () => {
    // Mock sessionStore with pending session
    // Set up streamDone callback to resolve the completionPromise
    // No fake timers needed — completionPromise resolves synchronously in onStreamDone
    
    // Now assert on state changes
    expect(sessionStore.promotePendingToActive).toHaveBeenCalled();
  });
});
```

Key points:
- **No fake timers needed** for the completion path — `Promise.race` resolves synchronously when `onStreamDone` or `onStreamError` fires
- **Fake timers may still be needed** for the 30-second timeout safety net in `sendMessage` if testing timeout behavior
- Mock state must be **mutable** (not frozen) so assertions can verify state changes
- The `done` flag provides a reliable exit signal independent of Zustand's state propagation (critical for E2E mock environments)

### Playwright

- **electron-playwright-helpers** for launching Electron
- **CDP** for communication with renderer
- **Injected scripts** for mocking `window.electron` in GUI tests
- **Mock localStorage** in setup.ts for Zustand persist

## Known Issues

### Skipped Tests

- **`model-selector.spec.ts`** — 1 test statically skipped due to init script ordering limitation (unreachable state — mock `getAvailableModels` rejection not reliably delivered). This is the sole static skip across all 67 E2E tests.

**Overall E2E composition:** 70 tests = 56 mock-based + 14 real IPC. When the `:8000` endpoint is available: **69 pass + 1 static skip**. When it is unavailable: **56 pass + 1 static skip + 13 real-IPC runtime skips** (the "invalid session ID" real-IPC test always runs).

### Per-Request Model E2E Tests

The `model-in-header-remove-tray` feature added two E2E tests that verify the per-request model reaches the assistant bubble header:

- **Mock-based** (`app.spec.ts`) — a test-local `onStreamDone` wrapper injects `model: 'mock-model'` into the stream-done payload; the test asserts the bubble header shows `mock-model` (and not `"Assistant"`). The shared `MOCK_ELECTRON_SCRIPT` is left untouched.
- **Real-IPC, live-backend-gated** (`electron-ipc.spec.ts`) — sends a message against a live OpenAI-compatible backend (`http://localhost:8000/v1`), then asserts the persisted `messages.model` equals the active model and that the header renders it. Runtime-skips when no backend is available.

Both sit behind the same live-backend gate as the other real-IPC tests (probe `GET /v1/models` on `:8000`).

### E2E Test Infrastructure

- **Mock-based E2E tests** now auto-start the Vite dev server via `webServer` config in `playwright.config.ts`. No manual setup required.
- **Real IPC E2E tests** require a live AI endpoint at `http://localhost:8000/v1` (OpenAI-compatible). If unavailable, tests auto-skip. The gate probes `GET /v1/models`.
- **LM Studio on `:1234`** does not affect test execution. The codebase endpoints (`DEFAULT_API_ENDPOINT`, `LM_STUDIO_ENDPOINT` in E2E specs) point at `:8000` only.

### Fixed Issues

- **Lint infrastructure** — FIXED. eslint was previously not installed (`pnpm lint` failed); the repo root now has an `eslint.config.mjs` and lint passes (0 errors, 0 warnings).
- **Double-marker race condition (R-1)** — FIXED. The `recoverInterruptedGenerations` function in `sessionStore.ts` now uses single-flight coalescing (`recoveryInFlight` module-level promise) to prevent duplicate `⏹ Generation stopped` markers when StrictMode double-mounts trigger concurrent recovery invocations. Tests verify: concurrent double-invocation → exactly ONE marker + `addMessage` ×1; sequential double-run → exactly one marker (sequential idempotency preserved).

### Thinking-Model Latency Caveat (W-2)

When using "thinking" models (e.g., DeepSeek, o-series) that have a long initial latency before the first token arrives, the 30-second timeout in the `sendMessage` polling loop (`chatStore.ts`) may fire before any content is produced. This is **not a bug** — it's the expected behavior for models with extended thinking phases.

**Workaround:** Users should select non-thinking models (e.g., Qwen, Llama) for faster responses. For thinking models, the 30-second timeout may need to be increased in production environments. This is tracked as a recommendation, not a bug.

## Common Mistakes

### Component tests

- **Missing wrapper** for providers (MemoryRouter, ThemeProvider)
- **Async state** without `act()`
- **Missing wait** for async operations

### Store tests

- **Missing renderHook** for Zustand
- **Missing act()** for mutations
- **Cross-store dependencies** not mocked
- **Frozen mock state** — mocks must be mutable so assertions can verify state changes after timer advancement
- **Stale closure tests must use setState** — When testing stream handlers that read `activeSessionId` via `useSessionStore.getState()`, set state via `useSessionStore.setState()` (not just mock return values) because the callbacks call `getState()` directly on each invocation
- **Copy-semantics mock requirement** — Unit tests for store async logic (especially `chatStore` methods that read from `db` and write to `generatingSessions`) must use **copy-semantics mocks** (`.slice()` + async delay) to mirror real IPC deserialization. Direct reference sharing in mocks causes tests to pass that would fail in production due to IPC serialization boundaries.
- **StrictMode double-mount awareness** — `recoverInterruptedGenerations` uses single-flight coalescing (`recoveryInFlight` promise) to prevent duplicate markers under StrictMode double-mount. Tests that verify recovery behavior must account for this: concurrent double-invocation should result in exactly ONE marker + ONE `addMessage` call.

### Promise.race tests

- **Using fake timers unnecessarily** — the `Promise.race` between `completionPromise` and `abortPromise` resolves synchronously when `onStreamDone` or `onStreamError` fires; no fake timers needed for the completion path
- **Forgetting to resolve completionPromise** — the `resolveCompletion` function is captured in the closure of `sendMessage()`; tests must call it to unblock the async flow
- **Missing `vi.useRealTimers()` cleanup** — if testing timeout behavior with fake timers, leave fake timers active for subsequent tests

### E2E tests

- **Missing wait** for loading states
- **Timeout** too short for AI responses
- **CDP connection** before Electron ready

### Component tests — MUI Autocomplete

- **`fireEvent.keyDown` doesn't open MUI Autocomplete** in jsdom — use `@testing-library/user-event` which properly simulates keyboard interactions for MUI Autocomplete dropdowns
- **`getByText('model-name')` vs `toHaveValue()`** — MUI Autocomplete renders selected value as input value, not text content. Use `toHaveValue()` for verifying selected values in the combobox input
- **Disabled Autocomplete can't be opened** — `mouseDown` on a disabled combobox does nothing. Test disabled state by checking `expect(combobox).toBeDisabled()` and verifying placeholder/noOptionsText instead

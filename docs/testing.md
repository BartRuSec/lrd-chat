# Testing in LRD Chat

## Overview

The project uses two testing frameworks:
- **Vitest** — Unit tests (components, stores, hooks, IPC)
- **Playwright** — E2E tests (full flow in Electron)

## Endpoint Convention

The app's default API endpoint is `http://localhost:8000/v1` (`DEFAULT_API_ENDPOINT` in `packages/shared/src/constants.ts` and `packages/electron/src/ipc/ai.ts`). This is an OpenAI-compatible endpoint (currently the MTPLX proxy, model `mtplx-qwen38-27b-optimized-quality`).

> **Note:** The E2E suite is fully offline — it does **not** require a live backend. All specs run against the deterministic in-page mock (`helpers/mock-electron.ts`); see [docs/tests-e2e.md](tests-e2e.md). `:8000` is only the app's runtime default, configured in Settings.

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

LRD Chat has a **single offline mock profile** — every spec injects a deterministic in-page `window.electron` mock and runs against the Vite dev server (no live AI endpoint, no Electron CDP, no SQLite, no build step). The mock returns a canned AI response on every stream, so the suite is 0-flaky and runs in ~2 minutes.

| Test | File | Tests | Description |
|------|------|-------|-------------|
| App Load | `app.spec.ts` | 17 | App loads, session creation, messaging, thinking state, auto-rename, session lifecycle, per-request model header (mock stream-done emits `model` → header shows it) |
| Stream Control | `stream-control.spec.ts` | 10 | Stop streaming (abortStream IPC, partial response preserved), streaming indicator, background generation toast, sidebar generating badge, inline title editing, send button lifecycle |
| Session Reliability | `session-reliability.spec.ts` | 8 | Delete sessions, message isolation, background generation session switching |
| MCP | `mcp.spec.ts` | 13 | MCP server connect/disconnect, tool invocation during chat |
| Electron IPC | `electron-ipc.spec.ts` | 10 | Full AI conversation flow ×2, session lifecycle, concurrent sessions, per-session abort, restart mid-generation, error attribution (dead endpoint), invalid session ID, multi-message history payload |
| MCP IPC | `mcp-ipc.spec.ts` | 9 | MCP tool-calling round-trip through the mock |
| Chat History Window | `chat-history-window.spec.ts` | 3 | Full-history regression, moving-window trim, UI states |
| Settings | `settings.spec.ts` | 9 | Settings reachability, blur valid endpoint autosaves, invalid endpoint on blur, gating, Test connection pass/fail |

The 1 skipped test — `model-selector.spec.ts` "model selector disabled when LM Studio is unreachable" — is a **pre-existing static skip** (Playwright init-script ordering makes it unreliable). It is the sole skip in the suite.

**Pattern** (mock-based E2E — specs inject the shared `window.electron` mock via `page.addInitScript`):

```typescript
import { CANNED_RESPONSE, MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

test('app loads and shows empty state', async ({ page }) => {
  await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
  await page.goto('/');
  expect(await page.evaluate(() => document.body.innerText)).toContain('LRD Chat');
});

// Assert against the canned response:
expect(assistantBubble).toBe(CANNED_RESPONSE);
```

See [docs/tests-e2e.md](tests-e2e.md) for the full mock profile (config, shared mock, running).

## CDP (Chrome DevTools Protocol)

The E2E suite no longer uses CDP (it runs a single offline mock profile). CDP is retained only for manual Electron debugging — launch with `--remote-debugging-port=9222` and inspect `http://localhost:9222/json/list`. See [docs/commands.md](commands.md#debugging).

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
pnpm e2e        # = playwright test --project=mock --workers=3
pnpm e2e:gui    # alias (same as `pnpm e2e`)
```

**Wall time:** a full run takes **~2.0 minutes** (parallel, 3 workers, 0 flaky across 3 consecutive runs). No live backend, no Electron launch, no build.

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
| E2E | 9 | 87 (1 static skip) | Playwright mock profile (offline; shared `helpers/mock-electron.ts`, canned AI response) |
| **Total** | **28** | **287 unit (268 GUI + 19 Electron) + 87 E2E** | |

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

- **`model-selector.spec.ts`** — 1 test statically skipped (init-script ordering makes the unreachable-state assertion unreliable). This is the sole static skip across all 87 E2E tests.

**Overall E2E composition:** 87 tests = 86 active + 1 static skip. The suite is fully offline (single mock profile) and requires **no** live backend.

### Per-Request Model E2E Tests

The per-request model is covered by a **mock-based** `app.spec.ts` test — a test-local `onStreamDone` wrapper injects `model` into the stream-done payload; the test asserts the bubble header shows it (and not `"Assistant"`). The shared `MOCK_ELECTRON_SCRIPT` is left untouched. No live backend is required.

### E2E Test Infrastructure

- The suite is a **single offline mock profile** — no live AI endpoint, no Electron CDP, no SQLite, no build step.
- All specs import one shared deterministic mock (`helpers/mock-electron.ts`) that returns a canned AI response.
- The Vite dev server is auto-started via the `webServer` config in `playwright.config.ts` (Vite-only, no Electron). No manual setup required.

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

# Testing

Two frameworks: **Vitest** for unit tests (components, stores, hooks, IPC, utils) and **Playwright** for E2E. Commands live in [COMMANDS.md](COMMANDS.md).

The E2E suite is **fully offline** — no live AI backend, no Electron, no SQLite, no build step. `http://localhost:8000/v1` is only the app's runtime default; tests never call it.

## Unit tests (Vitest)

Test files are colocated with their source: `*.test.ts` beside stores/hooks/utils/IPC, `*.test.tsx` beside components (inside their Atomic-Design tier directory). The GUI runs in `jsdom` with `globals: true` and `setupFiles: ['./src/test/setup.ts']`; the electron package runs node-side with `include: ['src/**/*.test.ts']`.

`packages/gui/src/test/setup.ts` pulls in `@testing-library/jest-dom/vitest`, mocks `localStorage` (required — `uiStore` uses zustand `persist`), and mocks `utils/eventsChannel`: a test installs the backend API surface it needs with `src/test/eventsChannel.ts`'s `setEventsChannel({...})` instead of touching `window.electron`, and simulates the main process's `data:changed` broadcast with `emitDataChanged({ domain, ... })`.

Components render with `@testing-library/react`; stores and hooks are exercised through `renderHook` + `act()`.

### Database tests (node:sqlite shim)

`better-sqlite3` is rebuilt for the Electron ABI by the root `postinstall`, so it cannot be loaded under plain Node. `db/db.test.ts` shims it with Node's built-in `node:sqlite` (`DatabaseSync`) — same SQL dialect, file-backed — so the **real** schema DDL (`db/schema/baseSchema.ts`, `db/migrate.ts`) and CRUD run for real, including the FTS5 content search (trigram `MATCH` is available in Node's bundled SQLite, so those tests never skip). The pure search query builders live in the messages domain instead — `messages/messages.search.data.test.ts` (no SQLite at all).

The `chat content search — FTS5` describe in `db/db.test.ts` also covers index maintenance under load: a 10,000-message scale test (100 sessions × 100 messages, all through the real `createSession`/`addMessage` write path) that measures **search time only** — the `performance.now()` clock starts after the seed — at ~1.3 s against a 2 s bound, run with `{timeout: 20000}` so the ~1–2 s seed cannot hit the default 5 s `it()` timeout. `resetFtsBrokenForTests()` resets the module-level `ftsBroken` flag between tests (mirroring `setDbPathForTests`), so one scenario's one-shot degradation never leaks into the next.

### Store-test rules

These four are non-obvious and cause tests that pass while the production path is broken:

- **Copy-semantics mocks.** Mocks for anything reading through `db` must return copies (`.slice()` plus a small async delay) to mirror real IPC deserialization. Sharing a reference makes a test pass that would fail across the IPC serialization boundary.
- **Stale-closure tests must use `setState`.** Cross-store reads go through `useSessionStore.getState()` at call time, so tests must set state with `useSessionStore.setState()` — changing a mock's return value does nothing.
- **Mock state must be mutable.** A frozen mock cannot record the state change an assertion is checking for.
- **Query-backed hooks need a wrapper.** `useSessions` / `useMessages` run under TanStack Query: mount a fresh `QueryClient` per test (`retry: false`) inside a `QueryClientProvider`, and mount `useDataChangedInvalidation` in that wrapper so `emitDataChanged` (from `src/test`) reproduces the production invalidation path. Non-React code (e.g. `chatStore`) reaches the **shared** module client (`utils/queryClient.ts`) directly instead — such tests seed and reset that singleton explicitly (`setQueryData` / `clear()` in `beforeEach`), since the wrapper's per-test client never touches it.
- **Startup recovery is a main-process test** (`messages.recovery.test.ts`): idempotence comes from `findInterruptedSessionIds` (last row is `user`), not from a coalescing promise.

### Streaming: test the reducer, not the store

The streaming state machine is a pure function — `packages/shared/src/turn.ts` (`@lrd-chat/shared/turn`: `applyStreamEvent`, `answerText`, `toolBlocks`). It takes a `TurnState` and a `StreamEnvelope` and returns the next `TurnState`, with no store, no IPC and no React involved.

- **Rules about streaming behaviour belong in `packages/shared/src/turn.test.ts`**, written as a table of (events in) → (blocks out). That covers delta accumulation, preamble retraction on a round's first `tool-call`, tool-result matching, artifact de-duplication and terminal transitions — no mocks at all.
- **`chatStore.test.ts` covers what the store adds on top**: routing an envelope to the right session's turn, dropping events from a session with no turn or from a superseded `turnId`, and the renderer's reactions to `settled` in `stores/chat/settleTurn.ts` (the toast, the order the bubble drops in, the background dot, pending-session promotion). **What gets persisted is a main-process test**: the policy table is `turns/turns.persist.test.ts`, titling/classification is `turns/turns.post.test.ts`, settlement/quit is `turns/turns.test.ts`.
- **`sendMessage` is fire-and-forget.** Awaiting it means "the request was dispatched", not "the turn finished". Drive completion by emitting a `done` / `error` envelope followed by `settled` (as the main process does, after persisting) and then flushing the microtask queue; there is no completion promise to await and no `Promise.race` to unblock.
- Emit envelopes with the `turnId` the store handed to `streamMessage` — `chatStore.test.ts`'s `createStreamMock` reads it back from the mock's call args.

### MUI Autocomplete in jsdom

- `fireEvent.keyDown` does not open an Autocomplete — use `@testing-library/user-event`.
- A selected value is the input's *value*, not text content: assert with `toHaveValue()`, not `getByText()`.
- A disabled Autocomplete cannot be opened; assert `toBeDisabled()` and check the placeholder / `noOptionsText` instead.

### Other common mistakes

| Area | Mistake |
|---|---|
| Component tests | Missing provider wrapper (`MemoryRouter`, `ThemeProvider`); async state without `act()` |
| Store tests | Missing `renderHook`; cross-store dependencies not mocked |
| E2E | Not waiting for a loading state |

## E2E tests (Playwright, mock profile)

A **single `mock` project**. Every spec injects a deterministic in-page `window.electron` via `page.addInitScript` and runs against the Vite dev server, which Playwright starts itself through the `webServer` config. It uses its own port (5183, `E2E_PORT` in `playwright.config.ts`), so it never latches onto a running `pnpm dev` Vite on 5173 — `reuseExistingServer` would otherwise pick that one up and a dozen specs fail for no code reason.

| Property | Value |
|---|---|
| Profile | single `mock` project (`packages/gui/playwright.config.ts`) |
| Backend / Electron CDP / SQLite / build step | none |
| Concurrency | `fullyParallel: true`, `--workers=3` from the CLI |
| Web server | `npx vite --port 5173 --strictPort` (Vite only) |
| Timeout / retries | `120000` ms / `0` |

Specs live in `packages/gui/e2e/*.spec.ts` and cover app load and messaging, attachments, stream control, session reliability, MCP (UI and IPC round-trip), the chat-history window, session categories (the tree UX — collapse/expand, in-category drag & reorder, multi-select drag; `session-tree-ux.spec.ts`), settings, and the model selector.

### The shared mock

`packages/gui/e2e/helpers/mock-electron.ts` is the single source of truth. It simulates the full IPC surface: session/message CRUD persisted to `localStorage`, deterministic streaming (`thinking` → chunks → done), every `on*` subscription, MCP connect rules, model-list / test-connection flags, and the category surface — `createCategory` / `setCategoryCollapsed` / `setSessionCategory` (which repositions to the START of the destination list's subsequence, mirroring the DB `start` placement) plus the `collapsed` field on categories.

Message CRUD mirrors the main process's broadcast behaviour: `addMessage` / `deleteMessagesFrom` (and `addAttachment`, which persists metadata the `getMessages` read joins back) each emit the session-scoped `data:changed` (`messages` domain) event after persisting — that is what the renderer's `useMessages` refetch rides on. `getMessages` returns **fresh copies** on every call: the TanStack refetch compares the result against the cached array, and returning the live (mutated) array would short-circuit that comparison and leave the list stale.

Session ordering is **user-defined**: `getAllSessions` returns sessions in array order (array order *is* the sort order — no `updatedAt` sort), a new session is `unshift`ed to the top, and `reorderSessions(orderedIds)` records each call in `__reorderCalls`, throws on an unknown id, and keeps omitted (pending) ids on top. The `session-reorder.spec.ts` exercises drag & drop against this mock: because Playwright has no native HTML5 drag, it dispatches real `DragEvent` / `DataTransfer` objects in-page, with small flush ticks between events so React re-reads the drag state before the next event.

| Export | Use |
|---|---|
| `MOCK_ELECTRON_SCRIPT` | The `window.electron` implementation to inject |
| `CANNED_RESPONSE` | The response every stream resolves to — assert against it directly |
| `DEAD_ENDPOINT` | An endpoint that fails like a dead backend (ECONNREFUSED) |
| `DEFAULT_ENDPOINT` | `http://localhost:8000/v1` |
| `TOOL_LOOP_TRIGGER` | User-message substring that triggers the MCP tool-loop scene |

Timing: thinking at 100 ms, first chunk at 300 ms, then one character every 20 ms. Per-scene behaviour is overridden through hooks set on the mock object — `__mockAiResponse`, `__models`, `__modelsReject`, `__deadEndpoints`, `__timeOffset`.

```typescript
import { CANNED_RESPONSE, MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

test('app loads and shows empty state', async ({ page }) => {
  await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
  await page.goto('/');
  expect(await page.evaluate(() => document.body.innerText)).toContain('LRD Chat');
});

// Because every stream is deterministic:
expect(bubbleContent).toBe(CANNED_RESPONSE);          // completed response
expect(CANNED_RESPONSE.startsWith(partial)).toBe(true); // aborted mid-stream
```

Do not add `electron-playwright-helpers` or a CDP-based profile back — the suite is deliberately Electron-free, which is what keeps it non-flaky and ~2 minutes long.

### Driving the app through its stores

Specs import `test`/`expect` from `./helpers/test` (not `@playwright/test`). That `test` installs `window._lrdChatSessionStore`, `_lrdChatStore` and `_lrdChatUiStore` after every `goto`/`reload`, so a spec can switch a session, send a message or raise a toast without the UI. The app itself exposes nothing for this: E2E always runs on the Vite dev server, which serves every module at `/src/...`, and the helper imports those same module instances into the page. Keep it that way — test plumbing does not belong in `main.tsx`.

### Known skip

`model-selector.spec.ts` — "model selector disabled when LM Studio is unreachable" is statically skipped: Playwright init-script ordering makes the assertion unreliable. It is the only skip in the suite.

### Flaky 'context destroyed' without a navigation

Intermittent `Execution context was destroyed, most likely because of a navigation` failures in the drag specs (no navigation actually happens) trace to two patterns:

- **Long async `page.evaluate`**: the Promise the evaluate returns is unowned in the page, so under `--workers=10` CPU contention V8 GC can collect it mid-flight — CDP `Promise was collected`, which Playwright's error rewriter reports as 'context destroyed'. The drag helpers therefore use `page.evaluateHandle(fn)` (pins the Promise as a DevTools remote object), then `await handle.evaluate((p) => p)` and `handle.dispose()`.
- **`page.reload()` + `waitForLoadState('networkidle')`**: the load-state tracking can still hold `networkidle` from the pre-reload document, so the wait resolves ~1 s early and the next ops run while the new document is still loading. Use `page.reload({ waitUntil: 'networkidle' })` instead.

When you see 'Execution context was destroyed' with no navigation, debug with `DEBUG=pw:protocol` and read the real CDP error for the failing call (`Promise was collected` / `Could not find object with given id`) — the reported message is Playwright's fallback, not the cause.

## CDP

The suite does not use CDP. It remains useful for debugging a running Electron by hand — see [COMMANDS.md](COMMANDS.md#debugging).

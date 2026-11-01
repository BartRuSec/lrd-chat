# LRD Chat Architecture

## Overview

LRD Chat is a desktop application built on Electron with a monorepo architecture (pnpm workspaces). The app consists of two main packages:

- **@lrd-chat/electron** — Electron main process (IPC handlers, database, preload)
- **@lrd-chat/gui** — Renderer process (React + MUI + Vite)

## Monorepo

```yaml
# pnpm-workspace.yaml
packages:
  - 'packages/*'
ignoredBuiltDependencies:
  - better-sqlite3
  - electron
  - esbuild
```

Shared dependencies (MUI, Zustand, better-sqlite3) are in root `package.json`.
DevDependencies (electron, vite, vitest, playwright) are also in root.

## Main Process (Electron)

### Entry Point

`packages/electron/src/main.ts`

- Creates `BrowserWindow` (1000x700, hidden initially)
- Per-platform close behavior — closing the window hides it on macOS (the Dock click shows the same window), quits elsewhere (see below)
- Dev mode: loads `http://localhost:5173` (Vite)
- Production: loads `file://` from `out/renderer/`
- Registers all IPC handlers on `app.whenReady()`
- Database path: `app.getPath('userData')` + `lrd-chat.db` (native per platform — e.g. macOS `~/Library/Application Support/LRD Chat/lrd-chat.db`)
- `disableHardwareAcceleration()` on macOS

### Window Lifecycle and Title

There is **no system tray** — LRD Chat is a normal desktop app, not a launcher.

**Close behavior is per platform.** On macOS the close button (and Cmd-W) **hides** the window instead of destroying it (`win.on('close')` in `main.ts` calls `preventDefault()` + `hide()`, leaving full-screen first if needed), and `app.on('activate')` (Dock click) shows and focuses the SAME window — so the live turn, scroll position, composer draft and open dialogs all survive a close, with nothing to rebuild. The app stays alive with no visible window until Cmd-Q. A real quit sets `quitting` in `before-quit` first, after which the window closes normally; `activate` creates a new window only when none exists. On Windows/Linux closing the last window quits (`window-all-closed` calls `app.quit()` when `process.platform !== 'darwin'`). `before-quit` runs cleanup once, whichever path triggered the quit: aborts every turn and waits (bounded) for each to persist its partial answer, disconnects MCP servers, sweeps the workspace, closes the DB. What a cold start still restores comes from persisted state, not from a surviving window: the active session (`sessionStore`), per-session reading position (`utils/scrollMemory.ts`) and the messages themselves (SQLite).

The window title is the document title, which comes from the static `<title>LRD Chat</title>` in `packages/gui/index.html`. There is no `win.setTitle` / `document.title` handling in source.
### WebPreferences

```typescript
webPreferences: {
  preload: getPreloadPath(),
  contextIsolation: true,  // Default since Electron 12
  nodeIntegration: false,  // Security — renderer without Node
  sandbox: true,           // Sandboxed preload: uses only contextBridge/ipcRenderer/webUtils, all sandbox-safe
}
```

### Preload Script

`packages/electron/src/preload.ts` is the fixed Vite build entry — a two-line shim (a side-effect import + a type re-export) over `packages/electron/src/ipc/ipc.preload.ts`, which holds the actual renderer-exposed API. The entry path and compiled filename (`preload.js`) never move: `main.ts`'s `getPreloadPath()` hardcodes them.

- Uses `contextBridge.exposeInMainWorld('electron', lrdChatApi)`
- Exposes `window.electron` as these method groups:
  - **sessions** — createSession, deleteSession, renameSession, getSession, getAllSessions
  - **messages** — getMessages, addMessage, streamMessage
  - **AI streaming** — `onStreamEvent`: ONE subscription carrying every kind of progress report (see [AI Streaming Protocol](#ai-streaming-protocol))
  - **files** — addAttachment, getFile (there is no file picker in the preload)
  - **settings** — getSettings, updateSettings, resetSettings (the main process is the single owner; the API key rides inside `updateSettings` and is encrypted at rest in `apikey.enc`)
  - **AI** — getConnectionState, checkConnection, testConnection, abortStream. Only `testConnection` takes explicit endpoint/key/apiType (it probes the Settings panel's **unsaved** draft values); the rest read the main process's own settings
  - **MCP** — `mcpList`, `mcpAdd`, `mcpUpdate`, `mcpDelete`, `mcpSetEnabled`, `mcpStatus`, `mcpConnect` (invoke). Tool-call progress rides the same `onStreamEvent` channel as the answer text.

## Renderer (GUI)

### Entry Point

`packages/gui/src/main.tsx`

```typescript
<React.StrictMode>
  <BrowserRouter>
    <ErrorBoundary>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <App />
      </ThemeProvider>
    </ErrorBoundary>
  </BrowserRouter>
</React.StrictMode>
```

### Components

Components live under `packages/gui/src/components/` in Atomic-Design tiers: `atoms/` → `molecules/` → `organisms/` → `layouts/`, composing downward only (lint-enforced in the root `eslint.config.mjs` — see [IPC Bridge](#ipc-bridge)). `templates/` and `pages/` exist as README stubs only. The app's single page **`src/App.tsx` stays at the root** — it wires `stores/` + `hooks/` + `theme`, and moving it down would churn every relative import for no user-facing gain.

**The per-component catalog — purpose, props, consumers, test file — is [`packages/gui/COMPONENTS.md`](../packages/gui/COMPONENTS.md). Read that, not this file, to find a component.**

Architectural wiring only:

| Concern | Owner |
|---|---|
| App shell, store/hook/theme wiring, connectivity `useEffect` on `[apiEndpoint, apiKey, apiType]` | `App.tsx` (root) |
| AppBar + Toolbar (menu button, model selector, theme toggle, settings gear) | `layouts/AppTopBar.tsx` |
| Settings `Dialog` body, composed of the per-section organisms; blur-autosave | `organisms/SettingsPanel.tsx` |
| Model selection gated on the `useConnection` status (main-owned connection state) | `organisms/AppBarModelSelector.tsx` |
| Session list + categories (grouped tree: top-level block first, then one bold `CategoryHeader` per category in user-defined order; per-category collapse/expand (persisted), drag-reorder of sessions and categories — incl. moving sessions between/within categories and multi-select drag; create/rename/delete, menu + DnD move-to-category) | `organisms/Sidebar.tsx` → `molecules/SessionRow.tsx`, `molecules/CategoryHeader` |
| Message area, streaming/thinking bubble, tool chips, artifacts | `organisms/ChatWindow.tsx` → `organisms/MessageList.tsx` |
| React error boundary (the one class component) | `layouts/ErrorBoundary.tsx` |

### Zustand Stores

| Store | Responsibility | Invariants worth knowing |
|---|---|---|
| `chatStore` | `turns`, `sendMessage` (deferred session creation + the token-windowed context via `buildContextWindow`), abort, background generation | `turns: Map<sessionId, TurnState>` is the single source of truth for in-flight generations — there is no parallel `streamingText`/`isThinking`/`isLoading`/`toolCalls`/`artifacts` state to keep in sync. The persisted message **list is not a store** — it is a per-session TanStack Query cache (`useMessages`, key `['messages', sessionId]`, see [Messages](#messages--per-session-list)), refreshed by the main process's `messages` broadcast. `sendMessage` is fire-and-forget; turns settle on the main process's `settled` event (`applyStreamEvent` → `stores/chat/settleTurn.ts`, UI reactions only). The renderer writes only the user row (and its attachments); the **assistant row and stop/fail marker are written by the main process** (`turns/`) — the displayed list refreshes through the `messages` broadcast; there is no renderer-side mirror to pollute. Every Map/Set mutation creates a new instance, or zustand will not re-render. |
| `sessionStore` | **Navigation only**: `activeSessionId`, `pendingSessionId`, `switchSession`, `setPendingSessionId`, `promotePendingToActive` | `activeSessionId` is persisted (`lrd-chat-session-nav`, like the layout in `uiStore`) so a reopened window or restarted app returns to the session being viewed; `App` clears it when the session no longer exists. The per-session **reading position** is kept by `MessageList` in `utils/scrollMemory.ts` (`lrd-chat-scroll`, only scrolled-up sessions leave an entry, capped at 200) and restored once when a session's rows first render. The session LIST is backend-owned and is **not** here — it is read through the `useSessions` TanStack Query hook (see below). `switchSession(id)` also clears that session's `pendingResponses` entry (the green dot's one pre-TTL dismissal). Delete flows live in `useSessions` (`deleteSession` calls `abortSession(id)` **before** `eventsChannel().deleteSession(id)` so the post-abort persist path finds the session already gone; `purgeNavigation(ids)` then clears active/pending/pendingResponses). |
| `uiStore` | `sidebarOpen`, `sidebarWidth`, `theme`, `settingsOpen` + `openSettings()` / `closeSettings()` / `setSidebarWidth()`, and the app's ONE notification slot (`toasts`, `showToast()`, `dismissToast()`) | `partialize` persists `theme`, `sidebarOpen` and `sidebarWidth` — toasts are transient and must stay out. `toasts` holds **at most one** entry: `showToast` replaces what is on screen rather than queueing behind it, so a stale success never sits in front of a fresh failure — and dismissing that failure cannot bring the stale one back. |

Pattern: `create<State>()` with selectors for granular re-renders — for GUI-owned state. Backend-owned data is **not** a store: settings, MCP, categories and the connection state are plain hooks holding per-component state — fetch on mount, re-fetch on the main process's `data:changed` broadcast, nothing optimistic — and the session list and the per-session message list are TanStack Queries (see below).
Settings are owned by the main process (`packages/electron/src/settings/` — everything except the API key lives in `<userData>/settings.json` via electron-store, the key alone in `apikey.enc` via safeStorage) and are **not** held in zustand. `hooks/useSettings.ts` is the pattern the other backend hooks follow: plain `useState`, no initial values (`settings` is `null` until the first response), a mount-time `settings:get` fetch, and a `data:changed` subscription (domain `settings`, through `utils/eventsChannel.ts`'s `subscribeDataChanged`) that re-fetches. Mutations are plain awaited `settings:update`/`settings:reset` invokes that patch nothing locally — the broadcast is what re-reads the views, and a failed re-fetch keeps the previous value rather than blanking it. Each response is a `SettingsSnapshot`: the settings plus state derived in main — `localEmbeddingsModelReady` (the on-disk model check), `embeddingsReady` (some embeddings backend is usable) and `autoClassifyActive` (master switch on AND embeddings ready) — so the renderer never re-implements readiness rules and a model id and its readiness always arrive together. Non-React code uses `fetchSettings()` / `updateBackendSettings()` — plain IPC, no state.  The hook returns `{ settings, loaded, update, reset, refresh }`; consumers gate on `loaded`/`settings` instead of reading placeholder defaults.
`hooks/useMcp.ts` holds the MCP server list + live statuses as per-component state over `mcp:list` + `mcp:status` — not persisted, the settings store (main process) is the source of truth. Mutations are plain awaited `mcp:*` invokes; the `data:changed` broadcast (domain `mcp`) re-fetches. The broadcast fires on every persisted write AND on every manager status transition, which replaces the old bounded `refreshUntilSettled` poll: a stuck `connecting` dot resolves when the manager's connect settles. `addServer`/`updateServer` **resolve to whether the write succeeded** (failures raise a toast) — the edit dialog uses that to decide whether to close.
`hooks/useCategories.ts` holds the session category list (create, rename, delete both modes, reorder) — not persisted, SQLite (the `categories` table) is the source of truth; mutations are plain `categor:*` invokes, the `data:changed` broadcast (domain `categories`) re-fetches. `deleteCategory(id, mode)` snapshots the category's session ids, aborts in-flight generations (`'with-sessions'` only), then calls `categor:delete`. It reads the session ids fresh over IPC (`session:getAll`); for `'with-sessions'` it runs `purgeNavigation(ids)` (from `useSessions`) to clear active/pending/pendingResponses. The session list itself re-reads on the `sessions` broadcast main emits alongside `categories` (FK `SET NULL` / deleted rows).

#### Sessions — backend list + navigation cursor

The session LIST is backend-owned. `hooks/useSessions.ts` reads it with TanStack Query (`['sessions']` → `session:getAll`, `staleTime: Infinity`, no refetch on focus — freshness is announced, never inferred). `main.tsx` mounts one `QueryClientProvider` and one root bridge, `useDataChangedInvalidation`, which turns every `data:changed { domain, sessionId? }` broadcast into `queryClient.invalidateQueries({ queryKey: [domain, sessionId?] })`. A query is chosen over a plain hook here because the list is read by several components (Sidebar, App) and a remount/switch must not flash an empty list — the cached value shows while the refetch runs. Settings/MCP/categories/connection stay on plain hooks.

- `useSessionList()` is the data-only subscription (App uses it, so App does not re-render on every stream event); `useSessions()` adds the navigation cursor, per-session generation state and the actions. Actions are plain awaited IPC with **no optimistic patch** — ordering, `sort_order` and FK rules live only in main. `forkToNewChat` is a plain helper (reads the list fresh over IPC) so the memoized `MessageBubble` needs no query subscription.
- Non-React code (`chatStore.sendMessage`, `settleTurn`, `useCategories`) reads the backend directly — `getAllSessions()` / `getSession(id)` — never a cache.
- `sessionStore` keeps only the per-window cursor. **`pendingSessionId`** holds a session created by the first message but not yet promoted; `promotePendingToActive()` runs after the response and title generation. `App.tsx` re-derives an orphan never-renamed "New Chat" / "New Chat #N" (`isNewChatName`, id ≠ `activeSessionId`) as pending once the list loads, and clears `activeSessionId` when the active session is gone (confirmed by a fresh `session:get`, because a just-created session may not be in the list yet).
- **Main emits `sessions`** after create / fork / delete / rename / reorder / setCategory, after an auto-classification commit (together with `categories`), and with category deletion. Emit happens AFTER the write commits, synchronously (`notify/notify.ts`).
- **Startup recovery lives in main** (`messages/messages.recovery.ts`, called from `main.ts` before the first window is created): every session whose LAST message is a `user` row gets a `⏹ Generation stopped` system marker. Idempotent by construction (the next run's last row is `system`), per-session try/catch.

See [Pending Session Lifecycle](#pending-session-lifecycle) for the full flow.

#### Messages — per-session list

The message list is backend-owned, one TanStack Query per session. `hooks/useMessages.ts` reads `messages:get` under `['messages', sessionId]` — the exact key shape the root `data:changed` bridge invalidates — with `staleTime: Infinity` and no refetch on window focus: freshness is announced by the main process's `messages` broadcast, never inferred. `ChatWindow` passes the active session id; the query is `enabled` only for a non-null id, and a switch to an uncached session resolves **empty** while loading — never the previous session's stale rows (no placeholder / `keepPreviousData`).

The shared `queryClient` lives in `utils/queryClient.ts` (one `QueryClientProvider` mounted in `main.tsx`) so non-React code can reach it: `chatStore.sendMessage` hands `queryClient.getQueryData(messagesQueryKey(sessionId))` to `buildTurnContext` as the context-window fallback (the last successful read, used only if the fresh DB read throws), and the finalize path's `primeMessages` runs `queryClient.fetchQuery` with a per-call `staleTime: 0` — a read that always hits the backend — **before** the settled turn is dropped, so the just-persisted row is in the cache the moment the live bubble is removed (no empty flash).

**Main emits `messages`** after `messages:add`, `messages:deleteFrom` and `files:addAttachment` (attachment metadata is joined on the read, so a chip can appear on a refetch without a new message row). Emit happens AFTER the write commits, synchronously (`notify/notify.ts`) — the same pattern as `sessions` above.

#### chatStore — the turn model

State fields are in `packages/gui/src/stores/chatStore.ts`. The design constraints behind them:

- **One record per in-flight generation.** `turns: Map<sessionId, TurnState>` replaced the parallel `streamingText` / `isThinking` / `isLoading` / `isPreparing` / `toolCalls` / `artifacts` / `streamError` / `generatingSessions` fields, which every call site had to keep in sync by hand. `isStreaming`, `isThinking` and the answer text are now **selectors** over the active session's turn (`hooks/useChat.ts`).
- **The state machine is a pure function.** `packages/shared/src/turn.ts` (`@lrd-chat/shared/turn`: `applyStreamEvent`, `answerText`, `toolBlocks`) has no store, no IPC and no React, so it is table-testable — `turn.test.ts` is where the streaming rules belong. **Both processes run it**: the renderer to show the live turn, the main process (`turns/`) to know exactly what to persist.
- **A turn is an ordered list of blocks** (`text` | `tool`), not a string plus a detached chip array. That is why `AssistantTurn` can render tool chips inside the answer bubble.
- **One subscription, mounted once.** `hooks/useStreamEvents.ts` forwards every envelope to `applyStreamEvent`; the store drops events whose `sessionId` has no open turn or whose `turnId` is stale. Eight per-send listeners with duplicated session filtering are gone.
- **`sendMessage` is fire-and-forget.** It persists the user message, builds the context window, opens the turn and returns. The turn is settled by the main process's `settled` event (sent after it persisted the outcome), which runs `stores/chat/settleTurn.ts`: the failure toast, dropping the live bubble in the right order, the background dot and pending-session promotion — UI reactions only. Persistence, title generation and classification are the main process's job (`turns/`). There is no `Promise.race`, and no polling loop — do not add one.
- **Every message write goes straight to the DB.** The user message (`sendMessage`) is persisted via `eventsChannel()`; the assistant/system rows are written by the main process on settle — no renderer-side list append or removal, in any session. The displayed list refreshes through the main process's `messages` broadcast (see [Messages](#messages--per-session-list)); a write for a background session lands in exactly one place — its own session's query cache, invalidated by sessionId.
- **Map mutations must create new instances** or zustand will not re-render.
- **Pending-session promotion never steals focus.** `promotePending` (`settleTurn.ts`) only calls `sessionStore.promotePendingToActive()` — which also sets `activeSessionId` — when the finishing session is *still* the active one. If the user has since switched to another session (`pendingSessionId` preserved by `switchSession`, see below), the pending session is instead unhidden via `setPendingSessionId(null)` alone, with no navigation change. Conflating the two (unconditionally promoting) used to yank the user's view back to a background session the instant its first response landed — indistinguishable, from the user's seat, from that OTHER session's generation being interrupted.
- **`pendingResponses` entries survive until the session is viewed or the TTL expires** — the green sidebar dot reads `hasPendingResponse()` off that Map. There is no separate toast: `sessionStore.switchSession()` clears the target session's entry as its one pre-TTL dismissal path; `autoResolveIndicators` (a pure function, 5-minute TTL) is the backstop for a session never revisited.

##### Turn settlement policy

One table, applied by the main process (`turns/turns.persist.ts`) for every outcome — the toast column is the renderer's reaction in `settleTurn`:

| Outcome | assistant row | system row | toast |
|---|---|---|---|
| `done` | full answer | — | — |
| `aborted`, some text | partial | `⏹ Generation stopped` | — |
| `aborted`, no text | — | `⏹ Generation stopped` | — |
| `error`, some text | partial | `⚠ Generation failed` | yes |
| `error`, no text | — (the bubble just disappears) | `⚠ Generation failed` | yes |

The short marker on the failure rows is deliberate: the actionable message with its error code goes to the toast, history keeps a one-line trace, and the user is never told the same thing twice. It cannot be dropped entirely — startup recovery (`messages.recovery.ts`) treats a session whose last row is a `user` message as an interrupted generation and would append a misleading "stopped" marker on the next launch. System rows render as centred muted captions rather than bubbles.

### Session Categories

Sessions can be grouped under named, persisted categories. A session belongs to exactly one category (`Session.categoryId: string | null`; `null` = top level / "No category"); category names need not be unique — entities are keyed by id.

- **Grouping is a pure util, not a store.** `buildSessionGroups()` (`utils/sessionGroups.ts`) — called by `Sidebar` via `useMemo` on its search-filtered list — renders the top-level (no-category) block first in input order, then one block per category in array order; inside a category, sessions render in input order too (user-defined by drag). A session whose `categoryId` matches no loaded category falls back to top level; empty categories still render a header, and a **collapsed** category (`Category.collapsed`) renders its header with no sessions at all. There is no `useSessionGroups` hook — search filtering is `Sidebar`-local.
- **State lives in the `useCategories` hook** (`hooks/useCategories.ts` — the hook and its mutation helpers live in that one file; there is no categories store), DB is the source of truth (not persisted). `deleteCategory(id, mode)` aborts in-flight generations (`'with-sessions'` only), then calls `categor:delete`; the `sessions` broadcast refreshes the list and `purgeNavigation(ids)` clears navigation state for `'with-sessions'`. `setCategoryCollapsed(id, collapsed)` persists the fold state through `categor:setCollapsed` — the `data:changed` broadcast re-reads the copy (success or failure → toast via `uiStore.showToast`).
- **Assignment is menu + DnD.** The `SessionRow` "Move to category" submenu ("No category" first) and dragging a row into a category block / onto its header both ride `session:setCategory` (session domain, in `sessions/sessions.ts`); it does not bump `updated_at`. A cross-category drag re-appends the session at the **end** of the destination block (DB + store), so the list matches the drop point; same-block drags and top-level drags are pure `session:reorder` rewrites.
- **Multi-select DnD.** The drag view state carries **all** dragged ids (`sourceIds: string[]`), not one: dragging a row in **select** mode moves every selected id, ordered by **display** position (top block first, then each category — the order the user sees), while an unselected row moves alone. A session dropped on a category header lands at that category's **end** (no edge); a session dropped on another session's row inserts at the top/bottom edge. Both ride one shared `applySessionMove` helper (sequential `setSessionCategory` for each changed id, then one `session:reorder` that renumbers the flat list 0..n-1). Toasts: `Chat moved to category` / `Chat moved to top level` (single), `${N} chats moved` (multi); errors `Failed to move chats` / `Failed to reorder chats`. After a multi-move the moved ids leave the selection and an empty selection exits select mode. Drag is gated only by an active search query (`dragEnabled = !trimmedQuery`) — select mode no longer disables it.
- **Delete modes** ride one channel, `categor:delete(id, mode)`: `'only'` is a single un-transactioned DELETE relying on the FK (`ON DELETE SET NULL`), `'with-sessions'` wraps the FTS shadow + sessions + category in one `BEGIN/COMMIT`.
- **Embedding classification** (`Category.description: string`, `autoClassifyActive: boolean`, schema v5/v6) auto-assigns a **currently-uncategorized** session by embedding-similarity against active categories — the assignment never overrides a manual or previous one, and editing a category's name/description later never retroactively touches existing assignments.
  - **Trigger**: fires exactly once per session, at the same "turn done, still New-Chat-named" moment as AI title generation (`turns/turns.post.ts`, `classifySession`) — not per message. Reusing that gate is deliberate: `isNewChatName(session.name)` staying true is, in practice, "this is still the first exchange" (the heuristic title fallback almost always renames the session away from that on the very first successful turn), so no separate "already attempted" column is needed; the only other guard is `sessions.category_id IS NULL`.
  - **Two embeddings backends, user's choice — `Settings.embeddingsProvider: 'local' | 'api'`, default `'local'`**:
    - **Local** (default, zero chat-connection dependency): a small curated on-device model (`LOCAL_EMBEDDING_MODELS` in `packages/shared/src/constants.ts`, default `Xenova/multilingual-e5-small`) run via `@huggingface/transformers`, `device: 'cpu'` — the native `onnxruntime-node` N-API binding, **not** `'wasm'` (Transformers.js's own env-detection swaps in `onnxruntime-node` whenever it detects a Node runtime, and `'wasm'` isn't even an accepted `device` value there — no documented way to force pure WASM from Node). The model is never bundled into the installer and never silently downloaded — the user picks one from the curated list in Settings and triggers an explicit **Download** (`embed:downloadModel`, progress pushed over `EMBED_DOWNLOAD_PROGRESS_CHANNEL`) into `app.getPath('userData')/models`. Packaging this needs `electron-builder.yml`'s `asarUnpack` for `onnxruntime-node`'s native binary AND the dependency declared in the ROOT `package.json` (not just `packages/electron/package.json` — electron-builder's dependency walker resolves against the repo root).
      - **Runs in its own `utilityProcess`, not the main process** (`embeddings/embeddings.worker.ts`, forked by `embeddings/embeddings.local.ts`'s `getWorker`) — empirically confirmed: `onnxruntime-node`'s native code blocks the event loop almost completely during load/inference (a 50ms timer ticked once during a 316ms pipeline load), and it can native-crash (`SIGTRAP` inside `onnxruntime::BFCArena::Extend` on a failed allocation). In the main process either of those freezes or kills the whole app (main IS the window process); in the worker, only it dies — Electron's clean `exit` event lets `embeddings/embeddings.local.ts` reject in-flight requests with a readable error and lazily respawn on the next call, instead of taking the app down. `embeddings/embeddings.local.ts` itself keeps the pure-filesystem parts (`isModelDownloaded`, `deleteModel`) and bridges everything else to the worker over `postMessage`/`parentPort`, request-`id`-correlated since a download and a classify call can be in flight together; `deleteModel` also posts an `evict` so the worker drops its in-memory pipeline for that model instead of silently continuing to serve it after the files are gone. `ipc/ipc.registry.ts` registers this module's channels (see `embeddings/AGENTS.md`). The worker can't call `app.getPath` itself (no Electron `app` API in a `utilityProcess`), so the model cache dir is handed over once via an `init` message right after fork. Built as a second Vite `lib.entry` alongside `main.ts` in `electron.vite.config.ts` (electron-vite has no dedicated `utilityProcess` build target), landing at `dist/main/embeddingsWorker.js` next to `main.js`.
    - **API** (opt-in): reuses the chat connection's `apiEndpoint`/`apiKey` via `@ai-sdk/openai-compatible` (`embeddings/embeddings.api.ts`) plus a manually-typed `Settings.embeddingsModel` — only viable when `apiType === 'openai'` (`@ai-sdk/anthropic`'s `embeddingModel()` throws unconditionally; Anthropic's API has no embeddings endpoint at all).
    - `embeddings/embeddings.ts`'s `resolveEmbeddings()` is the one dispatch point — it decides which backend to use and produces the `embedding_model` key stored on each category (`"local:<modelId>"` / `"api:<modelId>"`, so switching model OR provider is the same kind of cache-invalidating change).
  - **Category representation is a CENTROID, not a bare seed** — and it tracks members leaving a category, not just joining. `categories.embedding` stores a raw running SUM (deliberately NOT pre-normalized), seeded from `name`(+`description`) embedded once, `"passage: "`-prefixed for the E5 model family (a session being scored is `"query: "`-prefixed instead — the standard E5 asymmetric-retrieval convention). Every session that joins a category is folded into the sum; every session that LEAVES via a manual move is subtracted back out exactly — exact, not approximate, specifically because the raw (non-normalized) sum preserves the magnitude information subtraction needs. Normalization happens once, at READ time, filtered to categories whose `embedding_model` exactly matches the current one.
  - **Recompute is bounded** (`CATEGORY_CENTROID_MAX_MEMBERS`, 50) and **moves to the background once a category is large** — a debounced, cancel-and-restart rebuild scheduler coalesces rapid successive moves into one rebuild of the final membership state, visible to the renderer as a small spinner (`EmbeddingsSettingsSection`, `CENTROID_REBUILD_STATUS_CHANNEL`).
  - **Decision rule — floor + margin, not a single threshold**: the top-scoring category wins only if its cosine similarity clears a floor **and** beats the runner-up by at least a margin (both overridable per user in Settings → Category auto-classification). An absolute floor alone would let an overly-broad category sit moderately close to everything and win by default; the margin requirement defeats that.
  - **"Suggest values from my data" calibration**: a Settings button that leave-one-out-tests the current floor/margin against the user's own already-categorized sessions and proposes new values (`CalibrateMatchDialog.tsx`).
  - All of the above — the centroid fold/unfold/rebuild math, the embedding-source dispatch, the classify/calibrate pipeline, and which file owns which piece of it — is documented in detail in `packages/electron/src/classification/AGENTS.md`, `packages/electron/src/categories/AGENTS.md`, and `packages/electron/src/embeddings/AGENTS.md`; read those before changing any of this, not this paragraph.
  - **Active-classify cap**: `MAX_ACTIVE_CLASSIFY_CATEGORIES` (`packages/shared/src/constants.ts`, 100) bounds how many categories may have `autoClassifyActive: true` at once, since each classification compares against one cached vector per active category. Enforced in `db.setCategoryContent` (throws) and mirrored in `CategoryDialog` (the switch disables once the cap is reached, computed client-side from the loaded category list).
  - **`CategoryDialog`'s Auto-classify control is HIDDEN, not shown disabled, when no embeddings backend is usable** (`SettingsSnapshot.embeddingsReady`, derived in main's `toSnapshot` — Local: `localEmbeddingsModelReady`; API: `apiType === 'openai' && embeddingsModel` non-empty) — a short text hint replaces it instead. A brand-new category defaults the switch to ON whenever embeddings are ready and the active-classify cap isn't already reached; editing an existing category always keeps its saved value. `SettingsPanel`'s "switching to Anthropic disables auto-classify" warning toast only fires when `embeddingsProvider === 'api'` (Local mode is unaffected by the chat connection's provider).
  - **"Autoclassify"** (`categor:classifyAll`, `getUnassignedSessionsForClassification` + `commitAutoClassifications`) is one global sidebar-header action (visible once some category has auto-classify active), not a per-category menu item. It classifies every currently-unassigned session against **all** active categories at once and assigns each to its own single best match — there's no "does it clear this one category's bar" restriction, since one run already covers every category. `limit` selects the N least-recently-active unassigned sessions per batch, one embed call per batch, returns `{ checked, assigned }`; sessions assigned in the same run are grouped by winning category and folded in one batched update per category (`foldSessionsIntoCategoryCentroid`), not one per session.
  - **GUI sync**: `classifySession` (called by `turns/` after a successful turn; no IPC channel) returns `outcome`/`categoryId`/`score`/`runnerUp`; main broadcasts `sessions` + `categories` once the assignment commits (single and bulk alike), so the sidebar regroups with no renderer patch or manual reload; the main process emits a `session-categorized` stream event with the category id so the renderer (`chatStore.applyStreamEvent`) can expand it if it was collapsed.
  - **Placement within the destination**: `db.setSessionCategory` takes a `position: 'start' | 'end'` (default `'end'`). The manual/menu "Move to category" path keeps `'end'` (unchanged, long-standing behavior); the auto-classify and bulk-classify paths use `'start'` — a newly-matched session should surface first, not get buried under existing category members — mirroring the same `MIN(sort_order) - 1` convention `createSession` already uses for a brand-new session.

### AI Streaming Protocol

`packages/shared/src/stream.ts` is the **single** declaration of the protocol — unlike the rest of the cross-process types like the other cross-process types (`packages/shared/src/types.ts`) it is declared once and imported by both packages through `@lrd-chat/shared/*`.

Everything travels on one channel, `ai:stream-event`, inside a `StreamEnvelope`:

```ts
interface StreamEnvelope { sessionId: string; turnId: string; round: number; event: StreamEvent }
```

`StreamEvent` is a discriminated union: `thinking-start`, `thinking-end`, `text-delta`, `tool-call`, `tool-result`, `artifact`, `done`, `error`, `settled`, `session-categorized`. `settled` (`status: done|error|aborted`) is always the last event of a turn and is sent only **after** the main process persisted the outcome — it, not `done`/`error`, is what the renderer reacts to. `session-categorized` (`categoryId`) may arrive after `settled`, once post-turn classification assigned the session. Adding a kind of progress report means adding one variant — not a channel, a preload method, a subscription and two duplicated types.

- **`error` is structured**, `{ kind, status?, raw }`. The main process owns the classification (`ai/ai.stream.error.ts`), where the HTTP status and the thrown error actually live; the renderer only formats a received `kind` into a sentence (`utils/generationErrors.ts`). Same ownership split as `ai:testConnection` → `EndpointErrorKind`. `raw` is for logging only (the main-process module logger, `packages/electron/src/logging/` — which redacts key-shaped patterns) and must never reach the UI or carry a credential.
- **`round` makes the agentic round boundary a fact**, not something the renderer infers from event ordering.
- **Every round streams live**, including tool-calling rounds. A round cannot be classified before it ends — a model may narrate and only then call a tool — so buffering to hide that narration also withholds the FINAL round, which is the entire answer. Instead the renderer retracts it: on the round's first `tool-call`, `turnReducer` (`@lrd-chat/shared/turn`) drops that round's open text block. The visible cost is a brief flash when the model narrates before calling a tool; that is intended behaviour, not a defect.
- **Abort is turn-scoped.** `activeTurns` in `ai/ai.ts` is registered for the whole turn (`runStreamTurn`), not per round, so `ai:abortStream` (`abortTurn`) still has something to abort while an MCP tool is running between rounds.

### Custom Hooks

| Hook | Description |
|------|-------------|
| `useChat` | Selectors over the active session's `turn` + sendMessage, **isStreaming**, **isThinking**, **hasBackgroundGenerating**, **stopGeneration** |
| `useMessages` | The per-session message list — TanStack Query over `messages:get` (`['messages', sessionId]`, `staleTime: Infinity`, no focus refetch — freshness rides the main process's `messages` broadcast); `enabled` only while a session is active; empty (never stale rows) while an uncached session loads |
| `useStreamEvents` | The app's single `onStreamEvent` subscription, mounted once in `App.tsx`; forwards every envelope to `chatStore.applyStreamEvent` |
| `useSessions` | TanStack Query over `session:getAll` (`useSessionList` = data-only) + navigation cursor from `sessionStore`, **isSessionGenerating()** / **isBackgroundGenerating()** / **hasPendingResponse()** memoized helpers (from `chatStore.turns` / `pendingResponses`), and plain-IPC actions (create, fork, delete(s), rename, reorder, setSessionCategory) |
| `useDataChangedInvalidation` | Root bridge (mounted once in `main.tsx`): `data:changed` → `queryClient.invalidateQueries` |
| `useSettings` | The main-owned settings snapshot (`settings` is `null` until the first response; consumers that seed `useState` from it must gate on `loaded`) + `update(key, value)`, `reset()`, `refresh()`; non-React `fetchSettings()` / `updateBackendSettings()` |
| `useConnection` | The main-owned connection state `{ status, models }` as a plain hook (`ai:connectionState` read on mount, re-read on the `models` broadcast) + the `checkConnection()` trigger |
| `useAutoResolveIndicators` | Interval-based cleanup (30s) for `pendingResponses` entries older than 5 minutes (TTL backstop — the normal path is viewing the session, see above); returns cleanup function for unmount |
| `useCategories` | The `useCategories` hook itself (state + actions, one surface) + `expandCategoryIfCollapsed` (called from `chatStore` on the `session-categorized` event when post-turn classification assigns a session); the Sidebar pairs it with a local `useMemo` over `buildSessionGroups` |

`useSessions` returns the raw backend list; the pending-session mechanics above are navigation state, not a list filter.

### StreamingIndicator States

`packages/gui/src/components/atoms/StreamingIndicator.tsx` — Four mutually exclusive states checked in priority order (`thinking` > `generating` > `backgroundGenerating` > `idle`):

| State | Props | Icon | Label | Trigger |
|-------|-------|------|-------|---------|
| `thinking` | `thinking={true}` | PendingActionsIcon (spinning) | "Thinking..." | The active turn's status is `thinking` (a `thinking-start` event) |
| `generating` | `generating={true}` | AutorenewIcon (spinning) | "Generating..." | Tokens streaming for active session |
| `backgroundGenerating` | `backgroundGenerating={true}` | AutorenewIcon (spinning) | "Generating in background..." | Another session has an open turn and the active one does not |
| `idle` | — | — | — (hidden) | No streaming activity |

Returns `null` when idle. Each state has a distinct spinning icon animation (CSS `@keyframes spin`).

**Wiring in ChatWindow:** `backgroundGenerating` is `true` when the active session has no open turn AND `useChat().hasBackgroundGenerating` is true (some other session's id is in `turns`). This ensures the background indicator only shows when the active session is NOT currently streaming.

### Settings Blur-Autosave

Settings persist on field blur (`SettingsPanel.tsx` → `handleSaveOnBlur()`); the mechanics are in [CONVENTIONS.md](CONVENTIONS.md#autosave-on-blur--field-validation-settings). What is guarded, and why:

- **Guarded fields**: `apiEndpoint` (http(s) URL via `validateEndpoint` → `isValidUrlFormat`) and `maxTokens` (integer `>= 1`, **no upper bound** — the backend decides what it can produce). `systemPrompt` / `temperature` / `selectedModel` / `apiKey` are unguarded, and are written whenever the guarded fields pass.
- **API-key race guard**: `apiKey` is sent only when the store already holds one (`if (apiKey) updateSetting('apiKey', localApiKey)`). `loadSettings()` populates the store asynchronously on mount, so blurring before it resolves would otherwise delete the encrypted key file on main.
- **Endpoint-switch reset** (aborts the active session, clears the chat) runs only when the endpoint is **valid** and differs from the persisted one — an invalid blur must not be able to abort a session.
- **Connectivity re-check** is owned by `App.tsx`'s `[apiEndpoint, apiKey, apiType]` effect, never by the blur handler.
- **Persistence** goes through `useSettings().update` → the `settings:update` IPC — the main process owns the write (`settings.json` + the encrypted `apikey.enc` for the key) and returns the fresh full settings, which the hook applies.

## IPC Bridge

### Pattern

```
GUI (renderer)  ←contextBridge→  Preload  ←IPC→  Main Process
                                  window.electron    ipcMain
```

- GUI calls `window.electron.<method>()` (from preload)
- Preload uses `ipcRenderer.invoke()` (returns value) or `ipcRenderer.send()` (streaming events)
- Main uses `ipcMain.handle()` (for invoke) or `ipcMain.on()` (for streaming)
- Streaming uses event-based IPC with cleanup functions: `ipcRenderer.on()` + `removeListener`

**Import boundaries (lint-enforced since F4.1, warn mode — starting-point violations in `ctx/arch-debt/baseline-F4.1.md`):** the root `eslint.config.mjs` encodes three of them — GUI code must not import the electron package (the renderer talks to main only through `window.electron`; the two TYPE-ONLY re-exports in `packages/gui/src/types/index.ts` are the accepted exception until they move to `@lrd-chat/shared` in F4.4/F4.5); inside electron, from outside a module folder only the entry `<m>.ts` and `*.types.ts` may be imported (`db/` exception: `db.ts` + `transaction.ts` together form its data-access surface); Atomic Design tiers compose downward only. `modules` → `ipc/` is deliberately NOT enforced yet — F4.2 breaks that cycle (notifier moves to a leaf) before the rule goes on.

### IPC Channels

| Channel | Direction | Handler | Description |
|---------|-----------|---------|-------------|
| `session:create` | renderer→main | handle | Create session |
| `session:delete` | renderer→main | handle | Delete session |
| `session:rename` | renderer→main | handle | Rename session |
| `session:search` | renderer→main | handle | Full-text search over user/assistant message content (FTS5 shadow table) → `SessionSearchHit[]` (`{ sessionId, matchCount, snippet }`) |
| `session:get` | renderer→main | handle | Get session |
| `session:getAll` | renderer→main | handle | All sessions |
| `session:reorder` | renderer→main | handle | Reorder saved sessions — payload is the **full session-id list, top-first**; the handler returns `void` or throws a real `Error` (`Failed to reorder sessions: …`) |
| `messages:get` | renderer→main | handle | Session messages |
| `messages:add` | renderer→main | handle | Add message — a pure persistence primitive, returns the persisted `Message`. No categorization policy here (post-turn classification runs in the main process, `turns/turns.post.ts`) |
| `messages:deleteFrom` | renderer→main | handle | Delete a message and every message after it in the same session (by `rowid`) — backs the "Revert" action on a user message bubble |
| `settings:get` | renderer→main | handle | Full settings with the decrypted API key merged in |
| `settings:update` | renderer→main | handle | Whitelist-merge a partial (`apiKey` routes to the encrypted file) → fresh full settings |
| `settings:reset` | renderer→main | handle | Back to `DEFAULT_SETTINGS` + cleared key |
| `ai:stream` | renderer→main | on | Stream to AI endpoint — payload `{ sessionId, turnId, messages: ChatMessage[], reasoningEnabled? }` (GUI builds the windowed messages array and mints the turnId; endpoint/model/key are main-process settings, read internally) |
| `ai:stream-event` | main→renderer | send | **The only** streaming channel — a `StreamEnvelope` carrying one `StreamEvent` (`thinking-start` / `thinking-end` / `text-delta` / `tool-call` / `tool-result` / `artifact` / `done` / `error` / `settled` / `session-categorized`). See [AI Streaming Protocol](#ai-streaming-protocol) |
| `data:changed` | main→renderer | send | Backend-invalidation broadcast — a `DataChangedPayload` (`{ domain, sessionId? }`, `domain` ∈ `sessions` / `categories` / `mcp` / `settings` / `models` / `messages`) sent to EVERY window after a main-owned write commits (emitted by `notify/notify.ts`'s `notifier.notifyChanged`, always AFTER the synchronous write). The backend-data hooks (`useSettings` / `useMcp` / `useCategories` / `useConnection`) subscribe on mount (through `subscribeDataChanged`), filter on their domain, and re-fetch — adding a domain never adds a channel (same rule as `ai:stream-event`). Main process is the single source of truth; the write's own invoke response is not the cache source |
| `ai:connectionState` | renderer→main | handle | Zero-arg cheap read of the main-owned connection state `{ status, models }` (cached in `ai/ai.connection.ts`) — no probe |
| `ai:checkConnection` | renderer→main | handle | Triggers a fresh `refreshConnectionState()` and resolves with the settled state (latest-issued check wins); broadcasts `models` as it transitions |
| `ai:testConnection` | renderer→main | handle | Reachability probe (`GET {base}/models`) → `{ ok, compatible, models }` |
| `ai:abortStream` | renderer→main | on | Abort in-flight stream |
| `files:addAttachment` | renderer→main | handle | Add attachment (MIME normalized from the filename) |
| `files:getFile` | renderer→main | handle | Get file |
| `files:prepare` | renderer→main | handle | Resolve each attachment: cached text, MCP extraction, or its path |
| `files:saveArtifact` | renderer→main | handle | Copy a tool-produced file where the user picks |
| `files:saveTextFile` | renderer→main | handle | Write in-memory text (e.g. exported MCP servers JSON) to a user-chosen path (Save As) |
| `files:openTextFile` | renderer→main | handle | Open a user-chosen JSON file (Open dialog) → `{ path, contents }`, or `null` when cancelled — backs the MCP import button |
| `files:readArtifact` | renderer→main | handle | Read a tool-produced file back for re-attaching |
| `mcp:list` | renderer→main | handle | All MCP servers (from the settings store's `mcpServers` field) |
| `mcp:add` | renderer→main | handle | Add + persist an MCP server (connects it if enabled) |
| `mcp:import` | renderer→main | handle | Import servers from an exported JSON document (the Export button's file / `claude_desktop_config.json` shape) — parses + validates all entries (all-or-nothing), persists them ENABLED with name-collision suffixes, fire-and-forget connects |
| `mcp:delete` | renderer→main | handle | Disconnect (best effort) + delete an MCP server |
| `mcp:setEnabled` | renderer→main | handle | Enable/disable — connects or disconnects the server |
| `mcp:status` | renderer→main | handle | Connection statuses of all MCP servers |
| `mcp:connect` | renderer→main | handle | Connect a single MCP server |
| `mcp:acceptCert` | renderer→main | handle | Accept the new public key a pinned server presented (the caller sends the key it displayed; must equal the pending one) and reconnect |
| `mcp:rejectCert` | renderer→main | handle | Reject a changed key: keep the old pin and disable the server |
| `mcp:trustCert` | renderer→main | handle | Switch a server with an untrusted certificate to `tlsTrust: 'pinned'` and reconnect (first successful connect pins) |
| `mcp:update` | renderer→main | handle | Update an MCP server's persisted config (`mcp:update`); disconnects any live connection then reconnects if enabled, returning the updated record
| `categor:list` | renderer→main | handle | All categories (`Category[]`) |
| `categor:create` | renderer→main | handle | Create a category (appends at the end — `sort_order = MAX + 1`) |
| `categor:rename` | renderer→main | handle | Rename a category (throws `Category not found: <id>` on unknown) |
| `categor:delete` | renderer→main | handle | Delete a category — `mode: 'with-sessions' | 'only'` (`'only'` = single un-transactioned DELETE via the FK; `'with-sessions'` = one transaction) |
| `categor:reorder` | renderer→main | handle | Reorder categories — payload is the **full category-id list, top-first** |
| `categor:setCollapsed` | renderer→main | handle | Persist a category's fold state (`id: string, collapsed: boolean`) — the `categories.collapsed` column; throws `Failed to update category: <error>` on failure |
| `categor:setContent` | renderer→main | handle | Replace a category's name/description/auto-classify flag wholesale (`id: string, content: CategoryContentInput`) — rejects activating past `MAX_ACTIVE_CLASSIFY_CATEGORIES`; a name/description change invalidates the cached embedding |
| `categor:classifyAll` | renderer→main | handle | "Autoclassify" — bulk-classify every currently-unassigned session against all active categories, each to its own best match (`limit?: number`) → `{ checked, assigned }` |
| `categor:checkCalibrationEligibility` | renderer→main | handle | Cheap, read-only — does enough categorized data exist for the "suggest values from my data" test? No embedding model touched → `CalibrationEligibility` |
| `categor:calibrateMatching` | renderer→main | handle | Read-only leave-one-out calibration test over already-categorized sessions (zero-arg — floor/margin from settings) → `CalibrationOutcome` (proposed threshold/margin + current-vs-proposed correct/wrong/skipped) — never mutates a centroid or a session's category |
| `categor:refreshCentroids` | renderer→main | handle | Fire-and-forget — resolves the embeddings backend and calls `ensureCategoryEmbeddings`, so a model/provider switch starts re-indexing right away instead of waiting for the next `classifySession`/`classifyAll` to trigger it lazily. No-ops if the backend can't be resolved (e.g. model not downloaded) |
| `embed:listModels` | renderer→main | handle | The curated local-embedding-model list (`LOCAL_EMBEDDING_MODELS`), each annotated with whether it's already downloaded |
| `embed:downloadModel` | renderer→main | handle | Explicit, user-triggered download — loads (and caches) the pipeline for a model id, pushing progress over `EMBED_DOWNLOAD_PROGRESS_CHANNEL` as it goes |
| `embed:deleteModel` | renderer→main | handle | Frees disk space — removes a downloaded model's cached files and evicts its in-memory pipeline; a no-op on a model that isn't downloaded |
| `categor:centroid-rebuild-status` (`CENTROID_REBUILD_STATUS_CHANNEL`) | main→renderer | send | `{ pendingCount }` — `CentroidRebuildScheduler`'s current pending-rebuild count, pushed to every open window on every schedule/completion. Drives `EmbeddingsSettingsSection`'s "Re-indexing…" indicator |
| `session:setCategory` | renderer→main | handle | Assign/unassign a session to a category (`sessionId: string, categoryId: string \| null`) — session domain. The move is synchronous; a fire-and-forget fold/unfold of the source/destination categories' centroids follows when an embeddings backend is usable (config read from settings) |


> The connection gate is main-owned state (`ai:connectionState` read, `ai:checkConnection` re-check, `models` broadcast). It probes with the side-effect-free `GET {endpoint}/models` (`getModels`), not the heavier `ai:testConnection`, which is deliberately not used for the gate.

### Renderer-Ready Bridge

`ipcMain.on('renderer-ready', ...)` — fires when renderer process is ready (no-op handler).

## Database

### SQLite (better-sqlite3)

- Singleton pattern via `getDb()`
- Path: `app.getPath('userData')` + `lrd-chat.db` (native per platform — e.g. macOS `~/Library/Application Support/LRD Chat/lrd-chat.db`)
- WAL mode (`PRAGMA journal_mode = WAL`)
- Foreign keys enabled

### Schema & migrations

The schema starts from a current base — `db/schema/baseSchema.ts` (always kept at the latest version; `BASE_VERSION = 7`) — which every fresh install runs once, setting `user_version = BASE_VERSION` and then applying any pending migrations. Every schema change is folded into the base schema **and** added as its own file under `db/migrations/` (a `{ version, description, up(db) }` object), registered in `db/migrations/index.ts`; a generic runner (`db/migrate.ts`) filters migrations newer than the database's current `user_version` and applies them in order, bumping the version after each. A fresh install lands straight at `BASE_VERSION` from the base schema and never runs the migration files; an existing install created before the migration system existed (or mid-chain) replays the registered migrations — `0002`–`0007` today — to catch up. Both paths share this exact same loop in `runMigrations`, so there is no separate "schema for new installs" to keep hand-in-sync with the migration chain.

```sql
sessions (id, name, model, system_prompt, category_id → categories.id, sort_order, created_at, updated_at)
messages (id, session_id → sessions.id, role, content, model (nullable — per-request model), created_at)
attachments (id, message_id → messages.id, filename, mime_type, data, size, extracted_text, extracted_by)
categories (id, name, sort_order, collapsed, created_at, updated_at)
messages_fts (FTS5 shadow table over messages — trigram tokenizer)
```

A server's `allowAttachments` field (default `true` — absent means on) decides whether a server's tools take part in the pre-send file pass. Since handler detection is automatic, this is the **only** opt-out: a web-search server whose tools take a URL can be kept out of the file pass without being disconnected. Edited in the Add/Edit MCP server dialog like any other server field, and carried through `mcp:add` / `mcp:update`.

A server's `maxToolCalls` field (normalized to a default of 8 when absent/invalid) is the per-server per-turn tool-call limit: the maximum number of tool calls that one server may execute in a single chat turn (one user message / agentic loop). `0` = unlimited, any positive integer is allowed, there is no upper bound. The dialog's **Tool call limit** field edits it; it rides `mcp:add` / `mcp:update` and the agentic loop reads it back through `mcpManager.getToolCallLimits()`.

`messages_fts` is an FTS5 **shadow table** (trigram tokenizer) that gives the sidebar's message-CONTENT search an inverted index instead of a scan. Only `user` / `assistant` rows are indexed — `system` markers never enter the table. It is maintained exactly where message rows change: `addMessage` inserts into the shadow when `role !== 'system'`, and `deleteSession` removes the session's shadow rows inside the same explicit transaction. `searchChatContent` (`messages/messages.search.data.ts`) serves the `session:search` IPC: a query of 3+ characters becomes an FTS5 `MATCH` (trigram ⇒ substring, case-insensitive), shorter queries fall back to `LIKE`; any FTS runtime error trips a sticky `ftsBroken` flag that serves `LIKE` for the rest of the process's life (one-shot degradation, no per-query retry).

`sessions.sort_order` (INTEGER) is the user-defined sidebar row order, written by drag & drop: **lower value = higher in the list**. New sessions land on top (`createSession` assigns `MIN(sort_order) - 1`, `0` for the first); a drag rewrites `0..n-1` over the ids the GUI sends (top-first) through `reorderSessions()`. `getAllSessions` orders by `sort_order ASC, id ASC`. `sort_order` is DB-owned and **not** part of the `Session` type; order travels through the query. Deleting a session does not renumber the rest (order is by value, gaps are meaningless), and renaming does not move a session to the top (order does not read `updated_at`) — an intended side effect.

Named session categories: a `categories` table (`id` PK, `name NOT NULL`, `sort_order`, `created_at`, `updated_at`) plus a nullable `sessions.category_id` FK (`ON DELETE SET NULL`). New categories append at the end — `sort_order = MAX(sort_order) + 1` with an explicit `?? 0` guard for the first (the `MAX` of an empty table is `NULL`, and the column is `NOT NULL`). `getAllCategories` orders by `sort_order ASC, id ASC`. `category_id` is DB-owned and **not** part of the `Session`/`Category` type; category order rides the query. Delete rides one channel, `categor:delete(id, mode)`: `'only'` is a single un-transactioned DELETE relying on the FK (enforcement rides on `getDb()`'s connection-level `PRAGMA foreign_keys = ON`, which is a no-op inside a transaction), `'with-sessions'` wraps the FTS shadow + sessions + category in one `BEGIN/COMMIT`.

`categories.description` (TEXT, default `''`), `auto_classify_active` (INTEGER boolean, default 0 — schema v5's rename of v4's `filter_active`; same on/off meaning, no longer tied to a phrase filter), `embedding` (BLOB, nullable — a `Float32Array`'s raw bytes, but a raw running SUM of member vectors, deliberately NOT normalized at rest, so a member leaving a category can be subtracted back out exactly; normalized once, at read time, in `classification/classification.centroid.ts`'s `getActiveClassifiableCategories`) and `embedding_model` (TEXT, nullable — `"local:<modelId>"`/`"api:<modelId>"`, the embeddings source `embedding` was computed with; a mismatch after switching model OR provider invalidates it) are schema v5's embedding-classification columns. Schema v6 adds `embedding_count` (INTEGER, default 0 — how many vectors are folded into `embedding`'s sum, the seed always counting as 1; the fold/unfold math's denominator). See [Session Categories](#session-categories) above for the matching/classification/centroid behavior these drive. Schema v4's `filter_phrases`/`filter_match_mode` columns were dropped by the v5 migration, after seeding any non-empty `filter_phrases` into `description` (comma-joined) so existing user effort wasn't lost outright.

`categories.collapsed` (INTEGER NOT NULL, default 0): the per-category sidebar fold state. The fold choice is persisted per category and restored on relaunch. The column is DB-owned and part of the `Category` type; it rides `categor:setCollapsed` (`setCategoryCollapsed()`).

The additive `extracted_text` / `extracted_by` columns on `attachments` cache text an MCP tool extracted from a file, so a resent history turn does not re-run a 60 s tool call on every request. The **full** text is cached; the per-request character cap is applied at composition time, so raising the cap later does not invalidate the cache. `extracted_by` (never the text) rides on `AttachmentMeta`, because that row set crosses IPC for the whole session on every load.

MCP server configurations — including **per-server credentials** (stdio `env`, http `apiKey`) — no longer live in SQLite: since the v7 migration (table `mcp_servers` dropped, no data migration — pre-release) they persist as full `McpServer` records in the settings store's `mcpServers` field (`<userData>/settings.json`, electron-store). The field is owned by `mcp/` and deliberately sits OUTSIDE `AppSettings`/`DEFAULT_SETTINGS`, so `settings:get`/`settings:update`/`settings:reset` never see or clobber it; `mcp.data.ts` reaches it only through `settings.data.ts`'s named `readStoredMcpServers`/`writeStoredMcpServers` accessors (the raw store is private to that file). A user who loses servers recovers them with the Settings → MCP Servers **Import** button, which accepts the Export button's own file.

### GUI Electron Guard

`packages/gui/src/utils/eventsChannel.ts` — the single accessor for the optional `window.electron`. `eventsChannel()` returns the full API or throws a user-facing error when the renderer runs outside Electron; call it fresh inside each function body (never hoist the result to module scope — tests stub the global after import). The GUI has no other DB path: `window.electron.addMessage()` is a pure persistence primitive with no categorization policy (see [Session Categories](#session-categories)'s `categor:classifySession`, triggered separately from `finalizeTurn.ts`).

## Sending Attachments to the Model

Attachments are sent to the model as OpenAI **multimodal content parts**.
`ChatMessage.content` is `string | ChatContentPart[]` where
`ChatContentPart = { type: 'text'; text } | { type: 'image_url'; image_url: { url } }`.

### No attachment is ever silently dropped

`fileToContentParts` (`packages/gui/src/utils/contentParts.ts`) **never returns
an empty array** — every attachment produces at least a placeholder part. Do not
reintroduce a nullable variant that lets `buildContentParts` fall back to the
bare user string: that path persisted a PDF, rendered its chip, dropped it from
the request, and the model answered "I received no attachment" — truthfully.

- images (`image/*`) → an `image_url` part with a `data:<mime>;base64,` URL,
  plus a text part when an OCR tool produced one;
- text-like files (`text/*`, `application/json`, `xml`, `yaml`, …) → an
  embedded `[File: name]` text part;
- a file an MCP tool could read → that extracted text, in full — the
  only limit is the context budget (`buildContextWindow`), which truncates
  with a visible marker;
- anything else → `[Attachment: name — mime, size. Content not included…]`.

**Wire-format change:** a message with attachments now always produces a
content-parts array. Only a message without attachments stays a plain string.

### The app states facts, it never instructs

Where a file is on disk is appended as a plain statement — `On disk at: …` —
with no verbs and no suggested operations. Whether an MCP tool gets used
follows from the **user's own prompt** ("run this script", "use Tika on it"),
matched by the model against whatever tools happen to be connected. A model
that replies "I don't have the content of that file" is an acceptable outcome:
the user can then name a tool, and the placeholder — regenerated into the
history on every send — still carries the filename, MIME and path one turn
later.

### MIME detection

`mimeFromFilename` (`packages/shared/src/constants.ts`) fills in from the
extension whenever the browser reports nothing or `application/octet-stream` —
Chromium leaves `File.type` empty for `.md` and most source formats. Applied
in `ChatInput.readFileData` and again in `files:addAttachment`, which is the
authority for what gets stored.

### Pre-processing (`files:prepare`)

Called once per send from `buildTurnContext` (called by `chatStore.sendMessage`),
after the session's messages are re-read and before composition — the only
point where both paths converge, so one round-trip serves the new turn and the
rebuilt history alike. Per attachment, never throwing:

1. cached `extracted_text` → returned, no tool call;
2. text-like MIME → left alone (the bytes already are the text), but still
   given a path;
3. an auto-detected handler → `mcpManager.callTool(qualified, { [pathArg]: filePath })`,
   result persisted;
4. otherwise → just the path, when `exposeAttachmentPaths` is on.

The handler is **detected, never configured** — an earlier iteration surfaced
the detection table in Settings and it told the user nothing ("pdf, docx, doc,
xlsx → office-converter › …, path argument: file_path"). The result is reported
back with its server and tool name so the turn can carry the same tool chip the
agentic loop produces (seeded via `withPreparedTools`): pre-processing happens
*before* the stream opens, so it emits no `tool-call` event of its own and the
user would otherwise see no sign that a document had been through Tika at all.

**Invariant:** text that came from a *tool* (`extractedBy` set) is returned
**without** `localPath`. Handing the model a path to a file whose text it
already has invites it to re-call the tool once per agentic round — 60 s each,
up to the turn's derived round budget (per-server tool-call limits, see the
Agentic Loop).

### Paths: the file is not copied

`resolveAttachmentPath` (`packages/electron/src/mcp/mcp.workspace.ts`) uses the
user's **real** path, from `webUtils.getPathForFile` via the preload bridge. A
copy would be a second, staler file, and a tool asked to run or convert one has
to be pointed at the actual file. `sourcePath` is renderer-supplied and
therefore untrusted — `fs.statSync().isFile()` gates it. Materializing from the
SQLite blob is the fallback, for a prior turn whose original may have moved.

The one directory the app owns is `<temp>/lrd-chat/<run UUID>/in/<id>/`, for
that fallback. It is swept on quit and at startup; the startup sweep is
**age-gated** so a second running instance does not lose its files. **No
writable output directory is invented** — we do not know whether a connected
tool writes output, or where it would want to.

### Capability detection

`packages/electron/src/mcp/mcp.capabilities.ts` indexes, per connected server,
which tools take a file: `security: 'filepath'` first (Tika and `mcp-wrapper`
both emit it), then name/type heuristics. Format hints are mined from the
description — Tika's literally lists "PDF, DOCX, XLSX…" and "1000+ file
formats", which marks it a generalist fallback. A reading tool is preferred
over one that writes to a file, because the text is wanted in the response.

Handlers are keyed `{serverId, toolName}` and the qualified name is re-derived
per call via `mcpManager.resolveQualifiedName`: the qualifier is built from the
server's **mutable display name**, so a stored qualified name would silently
stop resolving after a rename.

### Files the model produces

`packages/electron/src/mcp/mcp.artifacts.ts` notices a produced file (the
`docx → pdf` case) from the **arguments the model passed**: output-ish keys
holding a path, sampled before the call so a pre-existing file is not claimed
as new. This needs no dictated output directory, works wherever the tool
actually wrote, and cannot claim a file the tool did not produce. Surfaced as
an `artifact` event → a row with "Save as…" and "Attach" (which *stages* the
file in the composer; it does not send a turn), rendered inside the turn bubble.

### Token budget

`buildContextWindow` estimates each image part as `IMAGE_TOKEN_ESTIMATE` (1000)
tokens and each text part by `ceil(chars/4)`. The **newest turn is never
dropped** — dropping it whole leaves a system-only request that the model answers
as if nothing had been asked. `fitMessageToBudget` shrinks it instead — images capped at
`ATTACHMENT_MAX_INLINE_IMAGES`, text allocated max-min fair so short labels
survive verbatim and only oversized parts are cut.

The budget is `settings.contextTokens` (Settings → Generation), user-set because
the backend's `/models` never reports a context size. Falling back to
`DEFAULT_CONTEXT_TOKENS` (8192) wastes most of a large-context model.

## Pending Session Lifecycle

This feature enables **lazy session creation** for messages: when no session exists, `sendMessage` creates a pending session automatically, and the session name is derived from a heuristic title.

**Note:** Clicking "+" **always creates a session immediately**. The pending-session flow is triggered only by `sendMessage` when `activeSessionId` is null.

### Flow

```
1. User clicks "+"
   → Sidebar.handleNewChat() calls createSession('New Chat', ..., nextNewChatNumber(sessions))
     + switchSession → persisted as "New Chat #N"
   → Session appears in sidebar immediately
   → Chat window is ready

2. User sends first message (no existing session)
   → chatStore.sendMessage(content)
   → activeSessionId is null → reads the list over IPC and creates the pending session via
     session:create("New Chat #N", ...) with N = nextNewChatNumber(list)
     — same numbering as the "+" button, so the name is "New Chat #N" either way
   → setPendingSessionId(session.id) — activeSessionId stays null
   → Session in DB (main broadcasts `sessions`), marked pending in sessionStore
   → AI response streams
   → Response complete → promotePendingToActive() IF the user is still on this
     session (activeSessionId === session.id) — otherwise only
     setPendingSessionId(null): unhide it without stealing focus back from
     wherever the user navigated to meanwhile (see Turn model above)
     → activeSessionId = session.id, pendingSessionId = null
   → generateSessionTitle(userMsg, aiResponse) — heuristic fast path + AI response enrichment
   → session:rename(id, title) → main broadcasts `sessions` → list refetches → sidebar updates
   → Session visible in sidebar with generated title
```

### Recovery on Navigation/Reload

```
App reload / SPA navigation
  → the sessions query loads on mount
  → App detects an orphan never-renamed "New Chat" / "New Chat #N" session:
    → sessions.find(s => isNewChatName(s.name) && s.id !== activeSessionId)
  → Sets pendingSessionId = orphan.id
  → If user sends message: reuses pending session
```

### Edge Cases

| Edge Case | Handling |
|-----------|----------|
| **AI response fails** | Session remains pending; user can retry or switch sessions |
| **Title generation throws** | Session keeps its numbered "New Chat #N" name; user can manually rename |
| **User clicks "+" then navigates away** | Session already created; clean state |
| **User sends message, then clicks "+" again** | New session created via "+" (no hint) |
| **User switches to another session while pending** | Pending session preserved; auto-detected on navigation back |
| **Empty user message** | Guard catches it before session creation |
| **Only a pending session in DB** | handleNewChat creates a new session regardless (always-creates behavior) |
| **User manually renames "New Chat"** | renameSession clears pendingSessionId; session shows in sidebar |

## Build System

### electron-vite

`electron.vite.config.ts`:
- **main**: `packages/electron/src/main.ts` → `out/main/main.js` (CJS)
- **preload**: `packages/electron/src/preload.ts` → `out/preload/preload.js` (CJS)
- **renderer**: `packages/gui/index.html` → `dist/` (React + Vite)
- Alias: `@lrd-chat/shared` → `packages/shared/src` (shared constants; **types** are not shared — see below)

### GUI Vite

`packages/gui/vite.config.ts`:
- Port: 5173
- Alias: `@lrd-chat/shared` → `packages/shared/src`
- Plugin: `@vitejs/plugin-react`

### Dev Script

`dev.mjs`:
1. Starts `npx vite --port 5173` in `packages/gui/`
2. Waits 3s
3. Starts `npx electron out/main/main.js --remote-debugging-port=9222`
4. SIGINT cleanup

## AI Integration

### AI Backend (OpenAI / Anthropic-compatible)

- **Endpoint**: `http://localhost:8000/v1` (OpenAI-compatible by default, currently MTPLX proxy) — defined in `DEFAULT_API_ENDPOINT` (`packages/shared/src/constants.ts`)
- **API type**: user-selectable in Settings — `openai` (default, `POST /v1/chat/completions`) or `anthropic` (Standard Messages API, `POST /v1/messages`); stored in the main-process settings (`apiType`), defaults to `DEFAULT_API_TYPE` (`'openai'`). The app talks to one endpoint; `apiType` only switches the request/response format and auth scheme
- **Auth**: OpenAI — `Authorization: Bearer <apiKey>`; Anthropic — `x-api-key: <apiKey>` + `anthropic-version: <ANTHROPIC_VERSION>`
- **Anthropic backend**: `@ai-sdk/anthropic` (`createAnthropic` in `ai/ai.request.ts`) owns the Messages-API request/response shape, SSE framing, and the streaming auth headers; `ai/ai.probes.ts` keeps a small hand-rolled `anthropicAuthHeaders` (`x-api-key` + `anthropic-version`) for the plain-HTTP connection probes, which have no `ai`-SDK equivalent
- **Dynamic endpoint**: Users can configure a custom endpoint (and API key) via the Settings dialog (gear icon in the AppBar); the app re-checks connectivity whenever the saved endpoint/key/API type changes

### Streaming

1. GUI calls `electron.streamMessage(sessionId, turnId, messages, reasoningEnabled?)` where `messages: ChatMessage[]` is the token-windowed history (system prompt pinned at index 0, oldest trimmed first). Connection/model settings (`apiEndpoint`, `apiType`, `model`, `apiKey`, `temperature`, `maxTokens`) are main-process-owned and read from the settings store inside `runStreamTurn` — they no longer cross IPC
2. Main builds the `ai`-SDK language model from `apiType` (`ai/ai.request.ts`'s `buildLanguageModel`):
   - **OpenAI**: `@ai-sdk/openai-compatible` → `POST /v1/chat/completions` (wrapped in `extractReasoningMiddleware` so inline `think` markup surfaces as reasoning)
   - **Anthropic**: `@ai-sdk/anthropic` → `POST /v1/messages`, auth `x-api-key` + `anthropic-version` (a keyless local backend gets a placeholder key that `stripPlaceholderAuthHeader` removes before the request leaves the process)
3. The provider SDK parses the wire protocol (OpenAI `delta.content`/`delta.reasoning_content`, Anthropic `content_block_delta` `text_delta`/`thinking_delta` frames); the app consumes the SDK's `fullStream` parts only
4. **Thinking phase**: the first `reasoning-delta` part emits `thinking-start`, then `thinking-end` when content deltas start
5. **Content phase**: `text-delta` parts emit `text-delta` (each chunk), then `done` at the end, or `error`
6. Only content text is stored in the message (reasoning/thinking is excluded)

The `ai:stream` and `ai:stream-event` channels are identical for both API types — the renderer is unaware of `apiType` at all.

### Per-Request Model in the Header

The `done` event carries a `model` field: `{ type: 'done', content, model }`. The main process captures the **first non-empty chunk-level `parsed.model`** from the SSE stream (the backend echoes the model it actually served — proxies may omit it) and ships `model: echoed ?? requested`; the requested model is never empty, because a turn with no model selected fails with the `no-model` error kind instead of guessing one. The `error` event carries no model.

The main process persists it on the assistant message (`messages.model` column, `turns/turns.persist.ts`) and `MessageBubble` renders:

```
'Assistant'
```

So the assistant bubble header shows the specific model that generated that message (raw id, e.g. `gpt-4o`) instead of the hardcoded `"Assistant"` label. Legacy rows (no `model`) fall back to the configured model.

### Context Window (Full History + Moving Window)

Chat requests carry the **full conversation history**, windowed to the model's context budget — not just the current user message. The window is assembled in the GUI by a pure utility; the main process forwards `messages` verbatim (thin transport).

**Utility:** `packages/gui/src/utils/messageWindow.ts` (unit-tested in `messageWindow.test.ts`)

| Export | Purpose |
|--------|---------|
| `estimateTokens(text)` | Deterministic heuristic `ceil(chars / 4)` — no tokenizer dependency |
| `estimateMessageTokens(msg)` | Content tokens + 4 per-message overhead (role/format) |
| `computeInputBudget(ctx, maxOutput)` | `ctx − min(maxOutput, ctx/2)`, floored at `min(1024, ctx)` (`MIN_INPUT_BUDGET`) |
| `buildContextWindow(systemPrompt, history, maxContextTokens, maxOutputTokens)` | Returns `{ window, totalTokens, trimmedCount }` — system message pinned at index 0 (omitted when empty/whitespace), trimming message-granular from the oldest, newest-first assembly |
| `DEFAULT_CONTEXT_TOKENS` / `MIN_INPUT_BUDGET` | Fallback context `8192` / budget floor `1024` |

**Assembly flow** (`chatStore.sendMessage`, step 5 → `buildTurnContext`):

```
eventsChannel().getMessages(sessionId) [fresh DB read = source of truth; current user turn already persisted in step 2]
  → filter to user/assistant       [DB system markers (e.g. `⏹ Generation stopped`) excluded]
  → fallback chain: DB read throws → cached list (queryClient's `['messages', sessionId]` — the last successful read) → single current user message
  → buildContextWindow(systemPrompt, history, maxContextTokens, maxTokens)
  → electron.streamMessage(sessionId, turnId, window, ...)   [ai:stream payload `messages: ChatMessage[]`]
```

**Token budget source:** `maxContextTokens` comes from the endpoint's `/v1/models` (`max_context_tokens`), read from the main process's **cached** connection state (`ai:connectionState` — a cheap read, never a fresh probe: a send must not pay the `/models` round trip). Endpoints not reporting it fall back to `DEFAULT_CONTEXT_TOKENS = 8192`.

**Guards:** an empty `messages` array is rejected in main with an `error` event (`kind: 'empty-messages'`) before any fetch. The heuristic can under-estimate tokens for CJK/code-heavy text; such requests surface through the same `error` path (a toast plus a `⚠ Generation failed` marker — see [Turn settlement policy](#turn-settlement-policy)).

### Title Generation

Title generation runs in the **main process** (`turns/turns.post.ts`, after a turn settles `done`) — it completes even if the window that started the turn has closed.

**AI title** — `sessions/sessions.titling.ts`'s `generateSessionTitle`: a non-streaming one-shot `generateCompletion` (temperature `0.3` when unset, reasoning explicitly disabled) — one provider path for both API types. The raw completion is cleaned by `extractTitle` (first sentence, markdown/fences/bullets/quotes stripped, capped at 125 chars; `'New Chat'` if empty); titles under 2 chars count as "no title". It is called by `turns/turns.post.ts` directly — there is no IPC channel for it.

**Heuristic fallback** — `sessions/sessions.titling.ts`'s `generateHeuristicTitle(userMessage)` (used when the AI title is missing or `'New Chat'`):
1. Extracts key terms from questions (first 5 words) or imperatives (first 6 words); anything else takes the first phrase (up to 6 words)
2. Caps at 45 chars (truncated with `...`)
3. Returns "New Chat" if the title is too short, empty, or generic

**Flow** (session still "New Chat"-like — `isNewChatName` from `@lrd-chat/shared/constants`):
```
turn settles done → persisted → session.name is 'New Chat'-like
  → classifySession(userMsg, aiMsg)           [not awaited; emits session-categorized on assignment]
  → generateSessionTitle(userMsg, aiMsg)
      → title (≥2 chars, not 'New Chat') → renameSession(title)
      → else → generateHeuristicTitle(userMsg) → renameSession(fallback)
  → a name the user set while the AI call ran is never overwritten
  → any failure logged, session keeps its current name
  → notifyChanged('sessions') after the rename
```

### Aborting a Stream

Since `AbortController` signals cannot cross IPC boundaries, a dedicated event is used:
1. GUI: `stopGeneration(sessionId)` → `window.electron.abortStream(sessionId)` (send)
2. Preload: `ipcRenderer.send('ai:abortStream', { sessionId })`
3. Main: `ipcMain.on('ai:abortStream', ...)` → looks up `activeTurns.get(sessionId)` → calls `controller.abort()` and releases the reader if one is open
4. Main SSE loop checks `fetchAbortController.signal.aborted` each iteration → breaks loop; the agentic loop also checks it before each round and right after every `callTool`
5. If aborted, `runStreamTurn` does NOT send `done` or `error`; `turns/` treats "returned without a terminal event" as an abort, persists the partial answer + `⏹ Generation stopped` marker, and sends `settled` (`aborted`). The renderer keeps the stopped bubble until that `settled` arrives (a turn stopped before its request ever reached main — still preparing attachments — is settled locally)
6. `activeTurns` tracks `{ turnId, controller, reader? }` per sessionId and is registered for the **whole** `ai:stream` handler, not per round — scoping it to a round left Stop with nothing to abort while an MCP tool was running between rounds, so the turn kept going while the GUI looked stopped

### Backend connectivity gate

`organisms/AppBarModelSelector.tsx` lets the user switch models from the main screen, but only while the backend is reachable. It holds **no local model list and does no probing** — everything but an `isSwitching` flag comes from `useConnection` (`status`, `models`), `useSettings` (`selectedModel`) and `uiStore` (`openSettings`, `showToast`). It takes no props: a failed switch goes to `uiStore.showToast`, the app's one notification surface.

`isDisabled = connectionStatus !== 'connected' || isSwitching || models.length === 0`, so a connected backend reporting zero models still disables the selector. The three rendered states are described in [USER-GUIDE.md](USER-GUIDE.md#model-selection).

**The connection state is owned by the main process** (`packages/electron/src/ai/ai.connection.ts`): `{ status: 'disconnected' | 'connecting' | 'connected', models }`, cached in a module variable so every window reads the same value. `hooks/useConnection.ts` is a plain hook like `useMcp`: read `ai:connectionState` on mount, re-read on the `data:changed` broadcast (domain `models`), keep the previous value when a read fails.

**`refreshConnectionState()`** (main, never throws):

```
→ claim a sequence number BEFORE any await (call order == issue order)
→ invalid URL format → 'disconnected' (the probe is never issued)
→ 'connecting' (previous models stay visible), broadcast `models`
→ getModels()                                    [GET /models via ai.probes.ts]
    → success, and still the latest-issued check → persist selectedModel = models[0]
      when none is selected (+ broadcast `settings`), 'connected' + models, broadcast `models`
    → failure                                    → 'disconnected', models [], broadcast `models`
    → superseded by a later check                → discarded (latest issued wins)
```

It runs from: app startup (`main.ts`), a settings write that changes `apiEndpoint` / `apiKey` / `apiType` (`settings:update` / `settings:reset` — blur-autosave means there is no Save button to hook), a stream error in `ai:stream` (so a backend that dies mid-session flips the selector back), and the explicit `ai:checkConnection` channel (`checkConnection()` in `useConnection.ts`), which the selector's refresh button, the hint's **Retry** and `SettingsPanel`'s endpoint-switch path call and which resolves with the settled state.

Switching a model is `updateBackendSettings({ selectedModel })` (`settings:update`) — an IPC round-trip, never a local-only write. There is no backend load/unload call. The endpoint-switch clean reset lives in `SettingsPanel` (`resetForEndpointSwitch`): abort the active session's generation, then write `selectedModel: ''`; the settings write itself triggers the re-check.

**Constraints:**
- The gate probes with the plain-HTTP `getModels` (internal to main — no IPC channel of its own), not the heavier `ai:testConnection`, which stays the explicit-parameter probe for the Settings panel's **unsaved** draft values.
- The connection state is main-owned derived state: the renderer never writes it, it only reads it (and asks for a re-check).
- The `ModelSelector` **inside** `SettingsPanel` is intentionally **not** gated: it is the surface where the user fixes a broken backend.

## MCP Subsystem

Model Context Protocol (MCP) lets the app register external servers that expose tools, then transparently invoke those tools during chat generation (an agentic loop). Server configuration persists in the settings store (`mcpServers` field — see Database below); live server state lives only in the main process.

### Components

| File | Role |
|------|------|
| `packages/electron/src/mcp/mcp.manager.ts` | `McpManager` singleton — the sole owner of MCP server state. Creates stdio (`StdioClientTransport`, spawned as a child process) or HTTP (`StreamableHTTPClientTransport`) transports, connects, lists tools, and calls tools. Stdio transports receive an augmented `PATH` (see `mcp.shell.ts`) so bare commands resolve; connect errors route through `describeMcpConnectError()` (`mcp.manager.internals.ts`). |
| `packages/electron/src/mcp/mcp.shell.ts` | `getAugmentedPath()` — resolves the user's real login-shell `PATH` (cached + in-flight deduped), prepends the process `PATH`, always appends static fallback dirs (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, …). Windows skips the probe. |
| `packages/electron/src/mcp/mcp.manager.internals.ts` | Private to `mcp.manager.ts`: `describeMcpConnectError()` (turns `ENOENT`/`EACCES` connect failures into friendly text), `withTimeout()` (`Promise.race` wrapper for connect + tool-call timeouts), `formatToolResult()` (joins text blocks, prefixes `[Tool error]`, caps output at `MCP_TOOL_RESULT_CAP` chars). |
| `packages/shared/src/commandLine.ts` | Shell-like tokenizer that splits the stdio dialog's single command-line field into executable + args. |
| `packages/electron/src/mcp/mcp.capabilities.ts` | Detects which of a connected server's tools take a file path (`security: 'filepath'` first, then name/type heuristics), mines format hints from tool descriptions, and picks the handler for a given file — preferring one that returns text over one that writes to a file. Servers with `allowAttachments === false` are excluded. |
| `packages/electron/src/mcp/mcp.workspace.ts` | `resolveAttachmentPath()` — the user's real file path (via `webUtils.getPathForFile`, stat-checked), falling back to materializing the stored blob under `<temp>/lrd-chat/<run UUID>/in/`. `sweepWorkspace()` clears this run's tree; the startup sweep is age-gated so concurrent instances do not wipe each other. |
| `packages/electron/src/mcp/mcp.artifacts.ts` | Notices files a tool produced from the output-ish path arguments the model passed, sampled before the call. No output directory is dictated. |
| `packages/electron/src/mcp/mcp.ts` | Entry point — the `mcp:*` IPC orchestration (`addServer`/`importServers`/`updateServer`/`deleteServer`/`setServerEnabled`/`connectServer`/`listServers`/`getServerStatuses`, moved here from `ipc/`) plus a re-export manifest over the files above (see `mcp/AGENTS.md`). `importServers` parses an exported JSON document (shared `parseAllServersJson` — also accepts `claude_desktop_config.json`), validates every entry, persists all-or-nothing ENABLED (name-collision suffixes), fire-and-forget connects. |
| `packages/electron/src/ipc/ipc.registry.ts` | `registerAllHandlers()` — the one call `main.ts` makes to register every IPC channel, including `mcp/mcp.ts`'s `MCP_EVENTS`. The loop applies the sender-frame check and `wrapIpc` (log the original error; rethrow `Failed to <errorContext>: <message>` with the module-declared context). |
| `packages/shared/src/ipc.ts` | The typed channel map (`IpcInvokeMap` / `IpcSendMap`) plus `defineEvents` — the single declaration of each channel's name, wire args and result; the preload's `invoke`/`send` and every module's `*_EVENTS` are checked against it. |
| `packages/electron/src/ai/ai.ts` | The agentic tool-calling loop (`runStreamTurn`, see below and `ai/AGENTS.md`). |
| `packages/electron/src/mcp/mcp.data.ts` | MCP server CRUD (`addMcpServer`/`getMcpServer`/`getAllMcpServers`/`setMcpServerEnabled`/`deleteMcpServer`/`updateMcpServer`) — persistence for the settings store's `mcpServers` field, composed on `settings.data.ts`'s `readStoredMcpServers`/`writeStoredMcpServers` (the module never sees the raw store).
| `packages/electron/src/ai/ai.connection.ts` | Main-owned connection state (`refreshConnectionState`, `getConnectionState`, `checkConnection`); sequence-token guard; broadcasts `models`. |
| `packages/electron/src/messages/messages.recovery.ts` | Startup recovery: `⏹ Generation stopped` marker for sessions whose last message is a `user` row. |
| `packages/gui/src/hooks/useSessions.ts` | Session list as a TanStack Query + navigation cursor + plain-IPC actions; `useSessionList` is the data-only subscription. |
| `packages/gui/src/hooks/useConnection.ts` | Connection state as a plain hook (`ai:connectionState` + `models` broadcast) and the `checkConnection()` trigger. |
| `packages/gui/src/hooks/useMcp.ts` | MCP server list + live statuses as a plain hook (not persisted — the settings store is the source of truth); mutations are plain `mcp:*` invokes, the `data:changed` broadcast re-fetches. |
| `packages/gui/src/hooks/useCategories.ts` | Session categories: the `useCategories` hook + mutation helpers in ONE file (not persisted — SQLite is the source of truth); `deleteCategory` coordinates the session purge/nulling through `sessionStore`, `expandCategoryIfCollapsed` is called from `chatStore`'s finalizeTurn. |
| `packages/gui/src/components/organisms/McpServersSection.tsx` / `organisms/AddMcpDialog.tsx` (form body `organisms/McpServerForm.tsx`) / `molecules/ToolCallList.tsx` | Settings UI (list, add/edit dialog, enable/disable/delete, export/import as JSON — import opens via `files:openTextFile`, imports via `mcp:import`) + inline tool-usage chips. Per-row: Edit icon (opens the prefilled edit dialog), Retry icon (shown only on `error` status), inline error caption, and a status dot (`data-testid`/`data-status`). `AddMcpDialog` handles both add and edit modes.

### McpManager singleton (`mcpManager`)

- **`connect(config)`** — builds a transport (`stdio` → `StdioClientTransport` from a spawned child process; `http` → `StreamableHTTPClientTransport` with optional headers), creates a `Client`, connects, and lists tools. Wrapped in `withTimeout(MCP_CONNECT_TIMEOUT)`. Failures never throw — the returned status becomes `'error'` (also set on mid-session transport death via `client.onclose`/`onerror`).

  **PATH resolution (stdio only)** — stdio transports are spawned with an augmented `PATH` from `getAugmentedPath()`: the process `PATH` segments first (so anything that connects today keeps working), then the user's login-shell `PATH` (a cached, in-flight-deduped `login -ic` probe with a 3 s timeout and stdout validation), then a static list of common install dirs (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, mise/cargo/bun/volta/fnm shims). This fixes the root-cause bug where a Dock/Spotlight-launched Electron has a minimal `PATH` lacking `~/.local/bin`, so a bare command like `mcp-wrapper` failed with `ENOENT` even though it works from a terminal. The probe runs at most once per process (concurrent startup connects share one in-flight promise). Windows skips the probe; the `http` branch is unchanged and never calls the probe.
  - **Friendly errors** — a stdio connect failure is routed through `describeMcpConnectError()`, which turns the common `ENOENT`/`EACCES` cases into self-explanatory text ("Command not found: `<executable>`. Check that it is installed and available on PATH, or use its absolute path…"; "Permission denied for command: `<executable>`.") and passes everything else (timeouts, transport errors) through unchanged.
  - **Per-server credentials (env + API key)** — stdio transports receive the server's own `env` overlaid on the augmented spawn env (`buildStdioEnv`, server values win, including a custom `PATH`); http transports send `Authorization: Bearer <apiKey>` (`buildHttpHeaders`), where the API key wins over any legacy custom `Authorization` header. Both are applied at connect time in `mcpManager.connect(config)`; `mcp:add` / `mcp:update` / `mcp:connect` / `mcp:setEnabled` pick them up with zero handler changes — they flow through `NewMcpServerInput`.
- **`getLlmToolsBundle()`** — returns `{ tools, toolToServer }`. Only connected + enabled servers contribute. Tool names are qualified as `sanitizedServerName__toolName` (lowercased name, non-alphanumerics → `_`) for uniqueness across servers, and a route map maps each qualified name back to its owning server + raw tool name.
- **`getToolCallLimits()`** — `Map<serverId, limit>` for exactly the servers `getLlmToolsBundle()` contributes (connected + enabled + ≥1 exposed tool). Absent/invalid values normalize to the default 8 (`MCP_DEFAULT_TOOL_CALLS_PER_TURN`); `0` = unlimited.
- **`callTool(qualifiedName, args)`** — routes to the owning server's client, calls the tool (wrapped in `withTimeout(MCP_TOOL_CALL_TIMEOUT)`), returns the formatted/capped result string.
- **`disconnect` / `disconnectAll`** — close clients / reset statuses. `disconnectAll` runs on `before-quit`.

### Agentic Loop (`ai/ai.ts`)

The `ai:stream` handler (`ipc/ipc.registry.ts`, thin) delegates to `ai/ai.ts`'s
`runStreamTurn`, which drives the `ai` SDK's own multi-step tool loop via
`streamText({ tools, prepareStep, stopWhen, ... })` (`buildAiSdkTools` in
`ai/ai.mcp.tools.ts` builds the `ai` SDK `ToolSet`; `runStreamTurn` owns the
`streamText` call and maps its `fullStream` parts onto `StreamEvent`s).

- **`prepareStep` is the primary limit enforcement.** Before every step it
  reads `buildAiSdkTools`'s `activeToolNames()` — derived from the same
  per-turn `callsPerServer` counters `execute()` maintains — and narrows
  `activeTools` to exclude any server that has already used up its per-turn
  `maxToolCalls`. Once every connected server is exhausted, `activeTools` is
  `[]`, which the SDK turns into no `tools` key at all on that step's
  request; the model then has nothing left to call and necessarily finishes
  with a non-`tool-calls` reason, ending the loop with its final answer — no
  fixed round count is required to make that happen, and a server's tool
  simply stops being offered once its limit is hit rather than being
  offered and then rejected.
- **`stopWhen: stepCountIs(roundBudget)` is a backstop, not the primary
  mechanism.** `roundBudget = computeTurnRoundBudget(getToolCallLimits())`:
  no exposed tools → 1; any limit `0` (unlimited) → `Infinity`; otherwise
  `sum(limits) + 1` (worst case the model round-robins one call per step
  across every server until each is independently exhausted, plus one final
  answer step). `getToolCallLimits()` returns exactly the servers
  `getLlmToolsBundle()` exposes (connected + enabled + ≥1 tool), so a
  no-tools server's limit can never inflate it.
- **The `execute()`-time rejection in `ai.mcp.tools.ts` is now only a safety
  net** for calls made in parallel within a single step — several tool
  calls to the same server issued together in one step can jointly overshoot
  the limit before the next step's `prepareStep` gets a chance to react.
  That path is unchanged from before: it does not execute the call, emits a
  `tool-result` error carrying `mcpToolCallLimitMessage`, and returns a
  `[Tool error]` string as the tool's result so the model gets in-band
  feedback. A sequential retry *after* `prepareStep` has already excluded a
  tool never reaches this path at all — the `ai` SDK's own tool-call
  validation treats it as calling an unknown tool for that step and handles
  it internally, without any additional `StreamEvent`.
- When **no** MCP servers are connected, `tools` is empty → the `tools` key
  is omitted from the request → byte-identical to prior behavior.
- **Every round emits live** — text and thinking alike, tool-calling rounds
  included. Nothing is buffered in the main process. A round cannot be
  classified before it ends (a model may narrate and only then call a
  tool), so buffering to hide that narration also withholds the final
  round, which is the entire answer; the renderer retracts the narration
  instead (see [AI Streaming Protocol](#ai-streaming-protocol)).
- The final `done.content` comes from `result.text` (the SDK's own
  accumulated final-step text), so an intermediate tool-calling round's text
  never reaches `done.content` or the database.
- One `AbortController` per turn is registered in `activeTurns` for the
  whole turn (not per step) — `ai:abortStream` aborts it, `streamText`
  receives it as `abortSignal`, and the fullStream loop also checks
  `signal.aborted` explicitly so a Stop pressed mid-tool-call is honored.
- Tool results are capped at `MCP_TOOL_RESULT_CAP` (20,000) chars.

### GUI → Main Flow

```
Add Server → addServer(input)
  → window.electron.mcpAdd(input)  [mcp:add]
    → db.addMcpServer() + (if enabled) mcpManager.connect()
    → data:changed (mcp) → useMcp re-fetch  [mcpList + mcpStatus]

Edit Server → updateServer(id, input)
  → window.electron.mcpUpdate(id, input)  [mcp:update]
    → db.updateMcpServer() + (if enabled) mcpManager.disconnect() + mcpManager.connect()
    → data:changed (mcp) → useMcp re-fetch  [mcpList + mcpStatus]

Connect / Retry → connectServer(id)
  → window.electron.mcpConnect(id)  [mcp:connect]
    → mcpManager.connect()
    → data:changed (mcp) → useMcp re-fetch — the broadcast also fires on the manager's
      status transitions, so a stuck `connecting` dot resolves when connect settles

Send message → chatStore.sendMessage(content, …)
  → window.electron.streamMessage(sessionId, turnId, …)  [ai:stream]
    → mcpManager.getLlmToolsBundle()
    → agentic loop (above), emitting on ai:stream-event:
        text-delta / thinking-* / done / error
        tool-call / tool-result / artifact
      → useStreamEvents → chatStore.applyStreamEvent
      → turnReducer → TurnState.blocks → AssistantTurn (chips + answer, one bubble)
    → done/error/abort → turns/: persist assistant row + marker → `settled` → settleTurn (toast, drop bubble)
    → done → turns/turns.post: title + classification → `sessions` broadcast, `session-categorized`
```

### Types

`packages/shared/src/types.ts` (re-exported by `packages/electron/src/types.ts` and `packages/gui/src/types/index.ts`):

- `McpServer` — persisted config (`id`, `name`, `type: 'stdio'|'http'`, `command`/`args` for stdio, `url`/`headers` for http, `enabled`, timestamps), plus per-server credentials: `env` (stdio, environment variables applied to the spawned process) and `apiKey` (http, sent as `Authorization: Bearer <key>`).
- `McpServerStatus` — live connection state (`connected` | `disconnected` | `connecting` | `error`), optional `error`, and listed `tools`.
- Tool-call progress is **not** a type of its own here: it is the `tool-call` / `tool-result` variant of `StreamEvent` in `packages/shared/src/stream.ts` (qualified `toolName`, display `serverName`, optional `result`/`error`), and in the renderer a `TurnBlock` of kind `'tool'`.
- `LlmTool` — the OpenAI `tools[]` entry shape injected into the request body.

### Constants

`packages/shared/src/constants.ts`:

| Constant | Value | Purpose |
|----------|-------|---------|
| `MCP_CONNECT_TIMEOUT` | `15000` ms | connect + `listTools` |
| `MCP_TOOL_CALL_TIMEOUT` | `60000` ms | a single tool call |
| `MCP_DEFAULT_TOOL_CALLS_PER_TURN` | `8` | default per-server tool-call limit per chat turn (`0` stored = unlimited) |
| `mcpToolCallLimitMessage(name, limit)` | — | exact error text the agentic loop feeds back when a server's per-turn limit is reached |
| `MCP_TOOL_RESULT_CAP` | `20000` chars | per-tool-result cap |


## Security

- `contextIsolation: true` — renderer isolated from Node
- `nodeIntegration: false` — renderer without `require()`
- `sandbox: true` — the preload is sandboxed: it uses only `contextBridge`/`ipcRenderer`/`webUtils`, all of which are available in sandboxed preloads, so it needs no Node builtins
- `contextBridge` — only way to expose API to renderer
- No `eval()` in renderer
- Content-Security-Policy — injected by the main process as a response header (`session.defaultSession.webRequest.onHeadersReceived`, no static meta tag in `index.html`), branched on `app.isPackaged`: the packaged `loadFile` build is strict (`script-src 'self'`, no `unsafe-eval`/script `unsafe-inline` — the only relaxation is `style-src 'unsafe-inline'`, needed by MUI/emotion and Shiki/react-markdown inline styles); the dev build additionally allows script `unsafe-inline`/`unsafe-eval` and the Vite HMR websocket (`ws://localhost:5173`)
- All permission requests denied — `session.defaultSession.setPermissionRequestHandler` answers `false` for everything; Electron 43 routes geolocation (location) through this same unified handler
- `window.open` denied (`webContents.setWindowOpenHandler` → `deny`; external URLs open in the OS browser via `shell.openExternal`); `will-navigate` outside the app's own origin is blocked (the app's origin is the Vite dev server in dev, `file://` when packaged)

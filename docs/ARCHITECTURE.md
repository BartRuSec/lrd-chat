# LRD Chat Architecture

## Overview

LRD Chat is a desktop application built on Electron with a monorepo architecture (pnpm workspaces). The app consists of two main packages:

- **lrd-chat-electron** — Electron main process (IPC handlers, database, preload)
- **lrd-chat-gui** — Renderer process (React + MUI + Vite)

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
- **Quit-on-close** — closing the window quits the app on all platforms (see below)
- Dev mode: loads `http://localhost:5173` (Vite)
- Production: loads `file://` from `out/renderer/`
- Registers all IPC handlers on `app.whenReady()`
- Database path: `~/Library/Application Support/lrd-chat/lrd-chat.db`
- `disableHardwareAcceleration()` on macOS

### Window Lifecycle and Title

There is **no system tray** — LRD Chat is a normal desktop app, not a launcher. `ipc/app.ts` holds only `mainWindowRef` + `setMainWindow`.

**Quit-on-close**: `win.on('close')` → `app.quit()`, guarded by a local `isQuitting` boolean set in `before-quit`. This overrides macOS's default hide-to-Dock behaviour, so closing the window fully quits on **all** platforms. `window-all-closed` → `app.quit()` is the backstop; `before-quit` sets `isQuitting = true` and closes the DB once.

The window title is the document title, which comes from the static `<title>LRD Chat</title>` in `packages/gui/index.html`. There is no `win.setTitle` / `document.title` handling in source.
### WebPreferences

```typescript
webPreferences: {
  preload: getPreloadPath(),
  contextIsolation: true,  // Default since Electron 12
  nodeIntegration: false,  // Security — renderer without Node
  sandbox: false,          // Required for preload with require('electron')
}
```

### Preload Script

`packages/electron/src/preload.ts`

- Uses `contextBridge.exposeInMainWorld('electron', lrdChatApi)`
- Exposes `window.electron` as these method groups:
  - **sessions** — createSession, deleteSession, renameSession, getSession, getAllSessions
  - **messages** — getMessages, addMessage, streamMessage
  - **AI streaming** — onStreamChunk, onStreamDone, onStreamError, onStreamThinking, onStreamThinkingDone
  - **files** — addAttachment, getFile (there is no file picker in the preload)
  - **API key** — loadApiKey, saveApiKey
  - **AI** — getAvailableModels, generateTitle, testConnection, abortStream. `streamMessage`, `getAvailableModels`, `testConnection` and `generateTitle` take an optional `apiType` (`'openai'` | `'anthropic'`, default `openai`) selecting the request/response format + auth scheme
  - **MCP** — `mcpList`, `mcpAdd`, `mcpUpdate`, `mcpDelete`, `mcpSetEnabled`, `mcpStatus`, `mcpConnect`, `mcpDisconnect` (invoke) + `onStreamToolCall`, `onStreamToolResult` (event subscribers for the agentic tool-calling loop)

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

Components live under `packages/gui/src/components/` in Atomic-Design tiers: `atoms/` → `molecules/` → `organisms/` → `layouts/`, composing downward only. `templates/` and `pages/` exist as README stubs only. The app's single page **`src/App.tsx` stays at the root** — it wires `stores/` + `hooks/` + `theme`, and moving it down would churn every relative import for no user-facing gain.

**The per-component catalog — purpose, props, consumers, test file — is [`packages/gui/COMPONENTS.md`](../packages/gui/COMPONENTS.md). Read that, not this file, to find a component.**

Architectural wiring only:

| Concern | Owner |
|---|---|
| App shell, store/hook/theme wiring, connectivity `useEffect` on `[apiEndpoint, apiKey, apiType]` | `App.tsx` (root) |
| AppBar + Toolbar (menu button, model selector, theme toggle, settings gear) | `layouts/AppTopBar.tsx` |
| Settings `Dialog` body, composed of the per-section organisms; blur-autosave | `organisms/SettingsPanel.tsx` |
| Model selection gated on `settingsStore.connectionStatus` | `organisms/AppBarModelSelector.tsx` |
| Session list + per-session badges | `organisms/Sidebar.tsx` → `molecules/SessionRow.tsx` |
| Message area, streaming/thinking bubble, tool chips, artifacts | `organisms/ChatWindow.tsx` → `organisms/MessageList.tsx` |
| React error boundary (the one class component) | `layouts/ErrorBoundary.tsx` |

### Zustand Stores

| Store | Responsibility | Invariants worth knowing |
|---|---|---|
| `chatStore` | Messages, streaming, `sendMessage` (full flow incl. deferred session creation and the token-windowed context via `buildContextWindow`), abort, background generation | `generatingSessions: Map<sessionId, {abortController, startedAt}>` is the single source of truth for in-flight generations. Stream callbacks re-read `activeSessionId` from the store on **every** invocation (never close over it), and each send filters events by its own `targetSessionId`. Background sessions are written **straight to the DB** via `db.addMessage()` — routing them through `get().addMessage()` pollutes the active session's array. Every Map/Set mutation creates a new instance, or zustand will not re-render. |
| `sessionStore` | Session list, active + pending session, CRUD, `switchSession`, orphan detection, `recoverInterruptedGenerations()` | `deleteSession` removes the session synchronously and does **not** re-read the DB afterwards (a refresh resurrects ghost rows); it calls `abortSession(id)` before `db.deleteSession(id)` so the post-abort persist path finds the session already gone. Recovery coalesces concurrent calls through a module-level `recoveryInFlight` promise (StrictMode double-mounts). |
| `settingsStore` | `apiEndpoint`, `apiKey`, `apiType`, `systemPrompt`, `temperature`, `maxTokens`, `selectedModel`, the fetched `models` cache, `connectionStatus`, `checkBackendConnection()` | `persist` uses a `partialize` **allow-list**: only the real settings are stored under `lrd-chat-settings`; `connectionStatus` and `models` are transient and must stay out. `sessionStore` is **dynamic-imported** here to break a store cycle — do not "fix" the resulting Rollup warning. |
| `uiStore` | `sidebarOpen`, `theme`, `settingsOpen` + `openSettings()` / `closeSettings()` | — |
| `mcpStore` | MCP server list + live statuses | Not persisted — SQLite is the source of truth. `refreshUntilSettled()` is a bounded, single-flight settle-poll (1.5 s interval, ≤ 20 s cap) wired into `loadServers()` so a stuck `connecting` dot always resolves. |

Pattern: `create<State>()` with selectors for granular re-renders.
`settingsStore` uses `persist` middleware with localStorage key `lrd-chat-settings` and a **`partialize`** allow-list — only the seven real settings (`apiEndpoint`, `apiKey`, `apiType`, `systemPrompt`, `temperature`, `maxTokens`, `selectedModel`) are persisted; transient `connectionStatus`/`models` are excluded.

#### sessionStore — pending session + recovery

The full `SessionState` interface is in `packages/gui/src/stores/sessionStore.ts`. The parts that are not obvious from reading it:

- **`pendingSessionId`** holds a session created by the first message but not yet promoted — `createSession()` deliberately does **not** set `activeSessionId`, it only returns the session. `promotePendingToActive()` runs after the response and title generation.
- **`loadSessions()`** auto-detects orphan "New Chat" sessions (name matches, id ≠ `activeSessionId`) and marks them pending, so a reload or SPA navigation recovers rather than stranding them. `useSessions` filters pending sessions out of the sidebar.
- **`deleteSession()`** filters the session out with a synchronous `set()` and does **not** refresh from the DB afterwards — a refresh resurrects ghost rows. It calls `abortSession(id)` **before** `db.deleteSession(id)`, so the post-abort persist path finds the session already gone.
- **`recoverInterruptedGenerations()`** persists `⏹ Generation stopped` markers for orphaned sessions on startup, coalescing concurrent calls through a module-level `recoveryInFlight` promise (React StrictMode double-mounts it) and try/catching per session.

See [Pending Session Lifecycle](#pending-session-lifecycle) for the full flow.

#### chatStore — streaming and background generation

State fields are in `packages/gui/src/stores/chatStore.ts`. The design constraints behind them:

- **Stream handlers take context as parameters, not closures.** `handleStreamChunk` / `handleStreamDone` / `handleStreamError` each receive `{ sessionId, activeSessionId, … }` and compare the two; anything captured in a closure goes stale the moment the user switches sessions mid-stream.
- **Background sessions are written straight to the DB.** `handleStreamDone` / `handleStreamError` call `db.addMessage()` directly rather than `get().addMessage()`, which would push another session's reply into the active session's `messages` array. User messages still go through `store.addMessage`.
- **`generatingSessions`** (`Map<sessionId, {abortController, startedAt}>`) is the single source of truth for in-flight generations; `abortSession()` looks its entry up there and is called by `deleteSession`.
- **Every send filters events by its own `targetSessionId`.** Stream channels are shared, so each listener returns early on `data.sessionId !== targetSessionId` — without it, concurrent sends double-fire.
- **`sendMessage` completes via `Promise.race`** of a completion promise against an abort promise, resolving `'done' | 'error' | 'aborted'`. There is no polling loop; do not add one.
- **Map and Set mutations must create new instances** or zustand will not re-render.
- **`pendingResponses` entries survive until the toast is dismissed or the TTL expires** — the green sidebar dot reads `hasPendingResponse()` off that Map. Cleanup happens in `ChatWindow.handleToastClick` or in `autoResolveIndicators` (a pure function using a 5-minute TTL).
- **`clearChat()` must reset every streaming field** — `generatingSessions`, `pendingResponses`, `backgroundGenerationToast`, `streamAborted`, `streamingText`, `isLoading`, `isThinking`, `backgroundStreamingSessions`, `backgroundErrorSessions`. A missed field leaves a phantom spinner.
- An abort persists `⏹ Generation stopped` as a **system** message, rendered as a centred muted caption rather than a bubble.

### Custom Hooks

| Hook | Description |
|------|-------------|
| `useChat` | Selectors from chatStore + sendMessage, loadMessages, **isStreaming**, **stopGeneration**, **backgroundGenerationToast** |
| `useSessions` | Selectors from sessionStore + loadSessions, createSession, **filtered displayedSessions**, **generatingSessions selector**, **isSessionGenerating()** memoized helper, **backgroundStreamingSessions**, **backgroundErrorSessions**, **hasPendingResponse()** memoized helper |
| `useSettings` | Selectors from settingsStore (incl. `apiKey`, `connectionStatus`) + updateSetting, resetSettings, switchModel, testConnection, resetForEndpointSwitch, **checkBackendConnection** |
| `useAutoResolveIndicators` | Interval-based cleanup (30s) for `pendingResponses` and `backgroundGenerationToast` entries older than 5 minutes; returns cleanup function for unmount |

The `useSessions` hook returns **`displayedSessions`** (a filtered list) instead of raw `sessions`. Pending "New Chat" sessions are hidden from the sidebar automatically. It also exposes `generatingSessions` (Map), `backgroundStreamingSessions` (Set), `backgroundErrorSessions` (Set), `hasPendingResponse()` (memoized function checking `pendingResponses.has(sessionId)`), and `isSessionGenerating()` (memoized function checking `generatingSessions.has(sessionId)`).

### StreamingIndicator States

`packages/gui/src/components/atoms/StreamingIndicator.tsx` — Four mutually exclusive states checked in priority order (`thinking` > `generating` > `backgroundGenerating` > `idle`):

| State | Props | Icon | Label | Trigger |
|-------|-------|------|-------|---------|
| `thinking` | `thinking={true}` | PendingActionsIcon (spinning) | "Thinking..." | `ai:stream-thinking` event (reasoning_content phase) |
| `generating` | `generating={true}` | AutorenewIcon (spinning) | "Generating..." | Tokens streaming for active session |
| `backgroundGenerating` | `backgroundGenerating={true}` | AutorenewIcon (spinning) | "Generating in background..." | `backgroundStreamingSessions.size > 0` and no active session streaming |
| `idle` | — | — | — (hidden) | No streaming activity |

Returns `null` when idle. Each state has a distinct spinning icon animation (CSS `@keyframes spin`).

**Wiring in ChatWindow:** `backgroundGenerating` prop is `true` when `isStreaming` is false (or thinking) AND `backgroundStreamingSessions.size > 0`. This ensures the background indicator only shows when the active session is NOT currently streaming.

### Settings Blur-Autosave

Settings persist on field blur (`SettingsPanel.tsx` → `handleSaveOnBlur()`); the mechanics are in [CONVENTIONS.md](CONVENTIONS.md#autosave-on-blur--field-validation-settings). What is guarded, and why:

- **Guarded fields**: `apiEndpoint` (http(s) URL via `validateEndpoint` → `isValidUrlFormat`) and `maxTokens` (integer `>= 1`, **no upper bound** — the backend decides what it can produce). `systemPrompt` / `temperature` / `selectedModel` / `apiKey` are unguarded, and are written whenever the guarded fields pass.
- **API-key race guard**: `apiKey` is persisted only when the store already holds one (`if (apiKey) updateSetting('apiKey', localApiKey)`). `loadStoredApiKey()` populates the store asynchronously on mount, so blurring before it resolves would otherwise unlink the encrypted key file.
- **Endpoint-switch reset** (aborts the active session, clears the chat) runs only when the endpoint is **valid** and differs from the persisted one — an invalid blur must not be able to abort a session.
- **Connectivity re-check** is owned by `App.tsx`'s `[apiEndpoint, apiKey, apiType]` effect, never by the blur handler.
- **Persistence** goes through `settingsStore.updateSetting` → zustand `persist` (localStorage `lrd-chat-settings`) plus the existing `settings:saveApiKey` IPC for the encrypted key. No dedicated IPC channel, preload method, DB column or type exists for this.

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

### IPC Channels

| Channel | Direction | Handler | Description |
|---------|-----------|---------|-------------|
| `session:create` | renderer→main | handle | Create session |
| `session:delete` | renderer→main | handle | Delete session |
| `session:rename` | renderer→main | handle | Rename session |
| `session:get` | renderer→main | handle | Get session |
| `session:getAll` | renderer→main | handle | All sessions |
| `messages:get` | renderer→main | handle | Session messages |
| `messages:add` | renderer→main | handle | Add message |
| `settings:loadApiKey` | renderer→main | handle | Read the encrypted API key from disk |
| `settings:saveApiKey` | renderer→main | handle | Persist the API key, encrypted |
| `ai:stream` | renderer→main | on | Stream to AI endpoint — payload `{ sessionId, messages: ChatMessage[], apiEndpoint, … }` (GUI builds the windowed messages array) |
| `ai:stream-chunk` | main→renderer | send | Response chunk |
| `ai:stream-done` | main→renderer | send | Stream end |
| `ai:stream-error` | main→renderer | send | Stream error |
| `ai:stream-thinking` | main→renderer | send | Thinking phase started |
| `ai:stream-thinking-done` | main→renderer | send | Thinking phase ended |
| `ai:getModels` | renderer→main | handle | Fetch models (type-aware auth: `x-api-key` for Anthropic, `Bearer` for OpenAI) |
| `ai:testConnection` | renderer→main | handle | Reachability probe (`GET {base}/models`) → `{ ok, compatible, models }` |
| `ai:generateTitle` | renderer→main | handle | Generate session title via LLM |
| `ai:abortStream` | renderer→main | on | Abort in-flight stream |
| `files:addAttachment` | renderer→main | handle | Add attachment (MIME normalized from the filename) |
| `files:getFile` | renderer→main | handle | Get file |
| `files:prepare` | renderer→main | handle | Resolve each attachment: cached text, MCP extraction, or its path |
| `files:saveArtifact` | renderer→main | handle | Copy a tool-produced file where the user picks |
| `files:readArtifact` | renderer→main | handle | Read a tool-produced file back for re-attaching |
| `mcp:list` | renderer→main | handle | All MCP servers (from SQLite `mcp_servers`) |
| `mcp:add` | renderer→main | handle | Add + persist an MCP server (connects it if enabled) |
| `mcp:delete` | renderer→main | handle | Disconnect (best effort) + delete an MCP server |
| `mcp:setEnabled` | renderer→main | handle | Enable/disable — connects or disconnects the server |
| `mcp:status` | renderer→main | handle | Connection statuses of all MCP servers |
| `mcp:connect` | renderer→main | handle | Connect a single MCP server |
| `mcp:disconnect` | renderer→main | handle | Disconnect a single MCP server |
| `mcp:update` | renderer→main | handle | Update an MCP server's persisted config (`mcp:update`); disconnects any live connection then reconnects if enabled, returning the updated record
| `ai:stream-tool-call` | main→renderer | send | Agentic tool call started (transient, not persisted) |
| `ai:stream-tool-result` | main→renderer | send | Agentic tool call finished (`done` / `error`) |
| `ai:stream-artifact` | main→renderer | send | A tool wrote a file at a path the model named |


> **Do not add a channel for the connection gate** — it reuses the existing `ai:getModels` handler as a side-effect-free `GET {endpoint}/models` probe. The heavier `ai:testConnection` probe is deliberately not used for the gate.

### Renderer-Ready Bridge

`ipcMain.on('renderer-ready', ...)` — fires when renderer process is ready (no-op handler).

## Database

### SQLite (better-sqlite3)

- Singleton pattern via `getDb()`
- Path: `~/Library/Application Support/lrd-chat/lrd-chat.db`
- WAL mode (`PRAGMA journal_mode = WAL`)
- Foreign keys enabled

### Schema

```sql
sessions (id, name, model, system_prompt, created_at, updated_at)
messages (id, session_id → sessions.id, role, content, **model** (nullable — per-request model), created_at)
attachments (id, message_id → messages.id, filename, mime_type, data, size, **extracted_text, extracted_by**)
mcp_servers (id, name, type, command, args, url, headers, **env, api_key**, enabled, **allow_attachments**, created_at, updated_at)
```

*Schema v7* — `mcp_servers.allow_attachments` (INTEGER, default 1) decides whether a server's tools take part in the pre-send file pass. Since handler detection is automatic, this is the **only** opt-out: a web-search server whose tools take a URL can be kept out of the file pass without being disconnected. Edited in the Add/Edit MCP server dialog like any other server field, and carried through `mcp:add` / `mcp:update`. Migrated by `migrateV6ToV7()`.

*Schema v6* — the additive `extracted_text` / `extracted_by` columns on `attachments` cache text an MCP tool extracted from a file, so a resent history turn does not re-run a 60 s tool call on every request. The **full** text is cached; the per-request character cap is applied at composition time, so raising the cap later does not invalidate the cache. Fresh installs create it via `CREATE_SCHEMA_V6`; v5 databases migrate via `migrateV5ToV6()`. `extracted_by` (never the text) rides on `AttachmentMeta`, because that row set crosses IPC for the whole session on every load.

*Schema v5* — the additive `mcp_servers` table stores MCP server configurations, including **per-server credentials**: `env` (JSON, same pattern as `headers`) for stdio servers' environment variables and `api_key` (plain TEXT) for http servers' API key. Fresh installs create it directly via `CREATE_SCHEMA_V5` (the v4 DDL plus two `ALTER TABLE … ADD COLUMN`); existing v4 databases migrate via `migrateV4ToV5()` (two non-destructive `ALTER TABLE … ADD COLUMN`, nullable → `undefined`). Existing sessions/messages/attachments are untouched.

### GUI DB Client

`packages/gui/src/db/client.ts` — thin wrapper on `window.electron`.
`checkElectron()` throws if `window.electron` is undefined.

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
- a file an MCP tool could read → that extracted text, capped at
  `ATTACHMENT_TEXT_CHAR_CAP` with a visible truncation marker;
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

Called once per send from `chatStore.sendMessage`, after `db.getMessages` and
before composition — the only point where both paths converge, so one
round-trip serves the new turn and the rebuilt history alike. Per attachment,
never throwing:

1. cached `extracted_text` → returned, no tool call;
2. text-like MIME → left alone (the bytes already are the text), but still
   given a path;
3. an auto-detected handler → `mcpManager.callTool(qualified, { [pathArg]: filePath })`,
   result persisted;
4. otherwise → just the path, when `exposeAttachmentPaths` is on.

The handler is **detected, never configured** — an earlier iteration surfaced
the detection table in Settings and it told the user nothing ("pdf, docx, doc,
xlsx → office-converter › …, path argument: file_path"). The result is reported
back with its server and tool name so `chatStore` can render the same tool chip
the agentic loop produces: pre-processing happens *before* the stream opens, so
it emits no `ai:stream-tool-call` of its own and the user would otherwise see no
sign that a document had been through Tika at all.

**Invariant:** text that came from a *tool* (`extractedBy` set) is returned
**without** `localPath`. Handing the model a path to a file whose text it
already has invites it to re-call the tool once per agentic round — 60 s each,
up to `MCP_MAX_AGENTIC_ROUNDS`.

### Paths: the file is not copied

`resolveAttachmentPath` (`packages/electron/src/mcp/workspace.ts`) uses the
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

`packages/electron/src/mcp/capabilities.ts` indexes, per connected server,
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

`packages/electron/src/mcp/artifacts.ts` notices a produced file (the
`docx → pdf` case) from the **arguments the model passed**: output-ish keys
holding a path, sampled before the call so a pre-existing file is not claimed
as new. This needs no dictated output directory, works wherever the tool
actually wrote, and cannot claim a file the tool did not produce. Surfaced as
`ai:stream-artifact` → a chip with "Save as…" and "Attach" (which *stages* the
file in the composer; it does not send a turn).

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
   → Sidebar.handleNewChat() always calls createSession('New Chat') + switchSession
   → Session appears in sidebar immediately
   → Chat window is ready

2. User sends first message (no existing session)
   → chatStore.sendMessage(content)
   → activeSessionId is null → creates pending session via sessionStore.createSession("New Chat")
   → setPendingSessionId(session.id) — activeSessionId stays null
   → Session in DB + sessionStore.sessions — HIDDEN from sidebar (useSessions filter)
   → AI response streams
   → Response complete → promotePendingToActive()
     → activeSessionId = session.id, pendingSessionId = null
   → generateSessionTitle(userMsg, aiResponse) — heuristic fast path + AI response enrichment
   → renameSession(id, title) → loadSessions() → sidebar updates
   → Session visible in sidebar with generated title
```

### Recovery on Navigation/Reload

```
App reload / SPA navigation
  → loadSessions() runs on mount
  → Detects orphan "New Chat" session:
    → sessions.find(s => s.name === 'New Chat' && s.id !== activeSessionId)
  → Sets pendingSessionId = orphan.id
  → useSessions hook filters it out (displayedSessions)
  → Sidebar correctly hides orphan
  → If user sends message: reuses pending session
```

### Edge Cases

| Edge Case | Handling |
|-----------|----------|
| **AI response fails** | Session remains pending; user can retry or switch sessions |
| **Title generation throws** | Session keeps "New Chat" name; user can manually rename |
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
- Alias: `@lrdchat` → `packages/shared/src` (shared constants; **types** are not shared — see below)

### GUI Vite

`packages/gui/vite.config.ts`:
- Port: 5173
- Alias: `@lrdchat` → `packages/shared/src`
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
- **API type**: user-selectable in Settings — `openai` (default, `POST /v1/chat/completions`) or `anthropic` (Standard Messages API, `POST /v1/messages`); stored in `settingsStore.apiType`, defaults to `DEFAULT_API_TYPE` (`'openai'`). The app talks to one endpoint; `apiType` only switches the request/response format and auth scheme
- **Auth**: OpenAI — `Authorization: Bearer <apiKey>`; Anthropic — `x-api-key: <apiKey>` + `anthropic-version: <ANTHROPIC_VERSION>`
- **Anthropic pure module**: `packages/electron/src/ipc/anthropic.ts` (URL builder, auth headers, `buildAnthropicRequestBody` — hoists the system prompt to top-level `system`, requires `max_tokens`, normalizes content blocks — and SSE parsers `parseAnthropicSSEData`/`parseAnthropicTitleText`)
- **Dynamic endpoint**: Users can configure a custom endpoint (and API key) via the Settings dialog (gear icon in the AppBar); the app re-checks connectivity whenever the saved endpoint/key/API type changes

### Streaming

1. GUI calls `electron.streamMessage(sessionId, messages, apiEndpoint, temperature, maxTokens, model, apiKey, apiType)` where `messages: ChatMessage[]` is the token-windowed history (system prompt pinned at index 0, oldest trimmed first)
2. Main branches on `apiType`:
   - **OpenAI**: `POST /v1/chat/completions` with `stream: true` (request body unchanged)
   - **Anthropic**: `POST /v1/messages` with `stream: true`, body built by `buildAnthropicRequestBody`, auth `x-api-key` + `anthropic-version`
3. SSE parsing:
   - **OpenAI**: `data: {...}` → `delta.content` or `delta.reasoning_content`
   - **Anthropic**: `data: {...}` frames → `parseAnthropicSSEData` (`message_start`, `content_block_delta` with `text_delta`/`thinking_delta`, `message_stop`; other event types ignored)
4. **Thinking phase**: OpenAI `delta.reasoning_content` / Anthropic `thinking_delta` triggers `ai:stream-thinking` (first occurrence), then `ai:stream-thinking-done` when content deltas start
5. **Content phase**: content deltas trigger `ai:stream-chunk` (each chunk), `ai:stream-done` (end), `ai:stream-error` (error)
6. Only content text is stored in the message (reasoning/thinking is excluded)

The `ai:stream` IPC channel and all `ai:stream-*` event channels are identical for both API types — the renderer is unaware of `apiType` except when passing it through.

### Per-Request Model in the Header

The `ai:stream-done` payload now carries a `model` field: `{ sessionId, content, model }`. The main process captures the **first non-empty chunk-level `parsed.model`** from the SSE stream (the backend echoes the model it actually served — proxies may omit it) and ships `model: echoed ?? requested ?? DEFAULT_MODEL`, which is always non-empty. `ai:stream-error` is unchanged (no `model` field).

The GUI persists it on the assistant message (new `messages.model` column, schema v3) and `MessageBubble` renders:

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

**Assembly flow** (`chatStore.sendMessage`, step 8):

```
db.getMessages(sessionId)          [DB = source of truth; current user turn already persisted in step 2]
  → filter to user/assistant       [DB system markers (e.g. `⏹ Generation stopped`) excluded]
  → fallback chain: DB error → store messages → single current user message
  → buildContextWindow(systemPrompt, history, maxContextTokens, maxTokens)
  → electron.streamMessage(sessionId, window, ...)   [ai:stream payload `messages: ChatMessage[]`]
```

**Token budget source:** `maxContextTokens` comes from the endpoint's `/v1/models` (`max_context_tokens`), cached in `settingsStore.models` (populated by the `App.tsx` connection effect and the Settings panel fetch — no extra IPC round-trip). Endpoints not reporting it fall back to `DEFAULT_CONTEXT_TOKENS = 8192`.

**Guards:** an empty `messages` array is rejected in main with `ai:stream-error` (`'Empty messages array'`) before any fetch. The heuristic can under-estimate tokens for CJK/code-heavy text; such requests surface through the existing `ai:stream-error` path (persisted as `[Generation failed: …]`).

### Title Generation

`packages/gui/src/stores/chatStore.ts` exports two title generation functions:

**`generateTitleWithAI()`** — AI-powered title generation:
1. Calls `window.electron.generateTitle({ userMessage, apiEndpoint, model, apiKey, apiType, ... })` (invoke)
2. Main process: `ai:generateTitle` handler → OpenAI: `POST /v1/chat/completions` (`stream: false`, `temperature: 0.3`, `max_tokens: 30`); Anthropic: `POST /v1/messages` (non-streaming, title text extracted via `parseAnthropicTitleText`)
3. Returns cleaned title (removes quotes, trailing punctuation)
4. Called **fire-and-forget** (`.then()/.catch()`) after assistant message is stored — non-blocking

**`generateSessionTitle()`** — Heuristic fallback (used when AI generation fails):
1. **Heuristic fast path**: extracts key terms from questions (first 5 words) or imperatives (first 6 words)
2. **AI response word enrichment**: for short/generic titles, enriches with words from the AI response
3. **Fallback**: returns "New Chat" if title is too short or generic

**Title generation flow** (after first response completes):
```
sendMessage completes → session.name === 'New Chat' → generateTitleWithAI()
  → .then(title => renameSession())
  → .catch → generateSessionTitle() (heuristic fallback)
  → .catch(() => {}) — silent failure, session keeps "New Chat" name
```

### Aborting a Stream

Since `AbortController` signals cannot cross IPC boundaries, a dedicated event is used:
1. GUI: `stopGeneration(sessionId)` → `window.electron.abortStream(sessionId)` (send)
2. Preload: `ipcRenderer.send('ai:abortStream', { sessionId })`
3. Main: `ipcMain.on('ai:abortStream', ...)` → looks up `activeStreamReaders.get(sessionId)` → calls `controller.abort()` and `reader.releaseLock()`
4. Main SSE loop checks `fetchAbortController.signal.aborted` each iteration → breaks loop
5. If aborted, main does NOT send `ai:stream-done` or `ai:stream-error` (GUI already cleared state)
6. `activeStreamReaders` Map in main process tracks `{ reader, controller }` per sessionId; cleaned up in `finally` block

### Backend connectivity gate

`organisms/AppBarModelSelector.tsx` lets the user switch models from the main screen, but only while the backend is reachable. It holds **no local model list and does no mount-time fetch** — everything but an `isSwitching` flag is read from `settingsStore` (`selectedModel`, `models`, `connectionStatus`, `switchModel`, `checkBackendConnection`) and `uiStore` (`openSettings`). Its only prop is `onSwitchError`, which reuses the existing error Snackbar.

`isDisabled = connectionStatus !== 'connected' || isSwitching || models.length === 0`, so a connected backend reporting zero models still disables the selector. The three rendered states are described in [USER-GUIDE.md](USER-GUIDE.md#model-selection).

**`settingsStore.checkBackendConnection()`:**

```
→ no window.electron / invalid URL format → 'disconnected' (no IPC call at all)
→ 'connecting'
→ window.electron.getAvailableModels(apiEndpoint, apiKey, apiType)     [ai:getModels]
    → success, and endpoint/apiKey/apiType unchanged since the call → 'connected' + models
    → failure, or a stale response (settings changed mid-flight)      → 'disconnected' / discard
```

The stale-response guard re-compares endpoint/apiKey/apiType after the `await`; `resetForEndpointSwitch()` also drops `connectionStatus` back to `'disconnected'`, because reachability is unknown until the next check.

It is triggered from: `App.tsx`'s `useEffect` on `[apiEndpoint, apiKey, apiType]` (startup plus every saved change — blur-autosave means there is no Save button to hook), the **Retry** button in the selector's hint, and `chatStore.handleStreamError` fire-and-forget (so a backend that dies mid-session flips the selector back).

Switching a model calls `settingsStore.switchModel(id)` — a **persist-only** setter. There is no backend load/unload call.

**Constraints:**
- The gate reuses `ai:getModels` as a side-effect-free probe — **do not add a channel for it**, and do not switch it to the heavier `ai:testConnection`.
- `connectionStatus` lives in `settingsStore` as the single source of truth for the selector, the hint, the startup attempt and the mid-session drop. It is excluded from `partialize` — never persist it.
- The `ModelSelector` **inside** `SettingsPanel` is intentionally **not** gated: it is the surface where the user fixes a broken backend.

## MCP Subsystem

Model Context Protocol (MCP) lets the app register external servers that expose tools, then transparently invoke those tools during chat generation (an agentic loop). Server configuration persists in SQLite (`mcp_servers`, schema v4, extended in v5 and v7); live server state lives only in the main process.

### Components

| File | Role |
|------|------|
| `packages/electron/src/mcp/manager.ts` | `McpManager` singleton — the sole owner of MCP server state. Creates stdio (`StdioClientTransport`, spawned as a child process) or HTTP (`StreamableHTTPClientTransport`) transports, connects, lists tools, and calls tools. Stdio transports receive an augmented `PATH` (see `shellEnv.ts`) so bare commands resolve; connect errors route through `describeMcpConnectError()`. |
| `packages/electron/src/mcp/shellEnv.ts` | `getAugmentedPath()` — resolves the user's real login-shell `PATH` (cached + in-flight deduped), prepends the process `PATH`, always appends static fallback dirs (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, …). Windows skips the probe. |
| `packages/electron/src/mcp/describeError.ts` | `describeMcpConnectError()` — turns `ENOENT`/`EACCES` connect failures into friendly text ("Command not found: …", "Permission denied for …"); everything else (timeouts, transport errors, plain `Error`s, non-`Error` values) passes through unchanged.
| `packages/electron/src/mcp/parseCommandLine.ts` | Shell-like tokenizer that splits the stdio dialog's single command-line field into executable + args. |
| `packages/electron/src/mcp/capabilities.ts` | Detects which of a connected server's tools take a file path (`security: 'filepath'` first, then name/type heuristics), mines format hints from tool descriptions, and picks the handler for a given file — preferring one that returns text over one that writes to a file. Servers with `allowAttachments === false` are excluded. |
| `packages/electron/src/mcp/workspace.ts` | `resolveAttachmentPath()` — the user's real file path (via `webUtils.getPathForFile`, stat-checked), falling back to materializing the stored blob under `<temp>/lrd-chat/<run UUID>/in/`. `sweepWorkspace()` clears this run's tree; the startup sweep is age-gated so concurrent instances do not wipe each other. |
| `packages/electron/src/mcp/artifacts.ts` | Notices files a tool produced from the output-ish path arguments the model passed, sampled before the call. No output directory is dictated. |
| `packages/electron/src/mcp/toolResult.ts` | `formatToolResult()` — joins text blocks, prefixes `[Tool error]` for error results, caps output at `MCP_TOOL_RESULT_CAP` chars. |
| `packages/electron/src/mcp/timeout.ts` | `withTimeout()` — `Promise.race` wrapper used for connect + tool-call timeouts. |
| `packages/electron/src/ipc/mcp.ts` | `registerMcpHandlers()` — the `mcp:*` IPC handlers (see below). |
| `packages/electron/src/ipc/ai.ts` | The agentic tool-calling loop (see below). |
| `packages/electron/src/db/db.ts` | `mcp_servers` CRUD (`addMcpServer`/`getMcpServer`/`getAllMcpServers`/`setMcpServerEnabled`/`deleteMcpServer`/`updateMcpServer`) + v3→v4 migration.
| `packages/gui/src/stores/mcpStore.ts` | GUI state for the server list (not persisted — SQLite is the source of truth). |
| `packages/gui/src/components/organisms/McpServersSection.tsx` / `organisms/AddMcpDialog.tsx` (form body `organisms/McpServerForm.tsx`) / `molecules/ToolCallList.tsx` | Settings UI (list, add/edit dialog, enable/disable/delete) + inline tool-usage chips. Per-row: Edit icon (opens the prefilled edit dialog), Retry icon (shown only on `error` status), inline error caption, and a status dot (`data-testid`/`data-status`). Per-row credential badges (outlined chips `env: N` for stdio with env, `API key` for http with a key) — set credentials are visible at a glance without showing their values. `AddMcpDialog` handles both add and edit modes.

### McpManager singleton (`mcpManager`)

- **`connect(config)`** — builds a transport (`stdio` → `StdioClientTransport` from a spawned child process; `http` → `StreamableHTTPClientTransport` with optional headers), creates a `Client`, connects, and lists tools. Wrapped in `withTimeout(MCP_CONNECT_TIMEOUT)`. Failures never throw — the returned status becomes `'error'` (also set on mid-session transport death via `client.onclose`/`onerror`).

  **PATH resolution (stdio only)** — stdio transports are spawned with an augmented `PATH` from `getAugmentedPath()`: the process `PATH` segments first (so anything that connects today keeps working), then the user's login-shell `PATH` (a cached, in-flight-deduped `login -ic` probe with a 3 s timeout and stdout validation), then a static list of common install dirs (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, mise/cargo/bun/volta/fnm shims). This fixes the root-cause bug where a Dock/Spotlight-launched Electron has a minimal `PATH` lacking `~/.local/bin`, so a bare command like `mcp-wrapper` failed with `ENOENT` even though it works from a terminal. The probe runs at most once per process (concurrent startup connects share one in-flight promise). Windows skips the probe; the `http` branch is unchanged and never calls the probe.
  - **Friendly errors** — a stdio connect failure is routed through `describeMcpConnectError()`, which turns the common `ENOENT`/`EACCES` cases into self-explanatory text ("Command not found: `<executable>`. Check that it is installed and available on PATH, or use its absolute path…"; "Permission denied for command: `<executable>`.") and passes everything else (timeouts, transport errors) through unchanged.
  - **Per-server credentials (env + API key)** — stdio transports receive the server's own `env` overlaid on the augmented spawn env (`buildStdioEnv`, server values win, including a custom `PATH`); http transports send `Authorization: Bearer <apiKey>` (`buildHttpHeaders`), where the API key wins over any legacy custom `Authorization` header. Both are applied at connect time in `mcpManager.connect(config)`; `mcp:add` / `mcp:update` / `mcp:connect` / `mcp:setEnabled` pick them up with zero handler changes — they flow through `NewMcpServerInput`.
- **`getLlmToolsBundle()`** — returns `{ tools, toolToServer }`. Only connected + enabled servers contribute. Tool names are qualified as `sanitizedServerName__toolName` (lowercased name, non-alphanumerics → `_`) for uniqueness across servers, and a route map maps each qualified name back to its owning server + raw tool name.
- **`callTool(qualifiedName, args)`** — routes to the owning server's client, calls the tool (wrapped in `withTimeout(MCP_TOOL_CALL_TIMEOUT)`), returns the formatted/capped result string.
- **`disconnect` / `disconnectAll`** — close clients / reset statuses. `disconnectAll` runs on `before-quit`.

### Agentic Loop (`ipc/ai.ts`)

The `ai:stream` handler runs an agentic loop (max `MCP_MAX_AGENTIC_ROUNDS` = 8 rounds):

```
getLlmToolsBundle() → { tools, toolToServer }
if tools.length > 0 (MCP servers connected):
  for round in 0..8:
    streamOnce(...)            # OpenAI or Anthropic SSE parse
    if no tool_calls: break
    for each tool_call:
      send('ai:stream-tool-call', { ..., status: 'calling' })
      mcpManager.callTool(name, args)
      send('ai:stream-tool-result', { ..., status: 'done' | 'error' })
    append assistant(tool_calls) + tool messages to workingMessages
send('ai:stream-done', { content: allText, model })
```

- `streamOnce()` (extracted) accumulates text deltas + partial tool args; it is called for both OpenAI and Anthropic backends.
- When **no** MCP servers are connected, `tools` is empty → the `tools` key is omitted from the request body → byte-identical to prior behavior.
- The `fetchAbortController` is shared across rounds; `ai:abortStream` aborts the in-flight fetch, and the loop checks `signal.aborted` before each round.
- Tool results are capped at `MCP_TOOL_RESULT_CAP` (20,000) chars; the loop is capped at `MCP_MAX_AGENTIC_ROUNDS` (8) rounds.

### GUI → Main Flow

```
Add Server → mcpStore.addServer(input)
  → window.electron.mcpAdd(input)  [mcp:add]
    → db.addMcpServer() + (if enabled) mcpManager.connect()
  → mcpStore.loadServers()  [mcpList + mcpStatus]

Edit Server → mcpStore.updateServer(id, input)
  → window.electron.mcpUpdate(id, input)  [mcp:update]
    → db.updateMcpServer() + (if enabled) mcpManager.disconnect() + mcpManager.connect()
  → mcpStore.loadServers() + refreshUntilSettled()  [mcpList + mcpStatus, bounded settle-poll]

Connect / Retry → mcpStore.connectServer(id)
  → window.electron.mcpConnect(id)  [mcp:connect]
    → mcpManager.connect()
  → mcpStore.loadServers() + refreshUntilSettled()

Send message → chatStore.sendMessage(sessionId, …)
  → window.electron.streamMessage(sessionId, …)  [ai:stream]
    → mcpManager.getLlmToolsBundle()
    → agentic loop (above), streaming:
        ai:stream-chunk / ai:stream-done / …
        ai:stream-tool-call / ai:stream-tool-result
      → chatStore.handleToolCall() → toolCalls state → ToolCallList chips
```

### Types

`packages/electron/src/types.ts` (duplicated in `packages/gui/src/types/index.ts`):

- `McpServer` — persisted config (`id`, `name`, `type: 'stdio'|'http'`, `command`/`args` for stdio, `url`/`headers` for http, `enabled`, timestamps), plus per-server credentials: `env` (stdio, environment variables applied to the spawned process) and `apiKey` (http, sent as `Authorization: Bearer <key>`).
- `McpServerStatus` — live connection state (`connected` | `disconnected` | `connecting` | `error`), optional `error`, and listed `tools`.
- `ToolCallEvent` — transient payload for `ai:stream-tool-call` / `ai:stream-tool-result` (`sessionId`, `callId`, qualified `toolName`, display `serverName`, `status: 'calling'|'done'|'error'`, optional `result`/`error`).
- `LlmTool` — the OpenAI `tools[]` entry shape injected into the request body.

### Constants

`packages/shared/src/constants.ts`:

| Constant | Value | Purpose |
|----------|-------|---------|
| `MCP_CONNECT_TIMEOUT` | `15000` ms | connect + `listTools` |
| `MCP_TOOL_CALL_TIMEOUT` | `60000` ms | a single tool call |
| `MCP_MAX_AGENTIC_ROUNDS` | `8` | max agentic rounds |
| `MCP_TOOL_RESULT_CAP` | `20000` chars | per-tool-result cap |
| `MCP_SETTLE_POLL_INTERVAL_MS` | `1500` ms | interval between status polls while any server is `connecting` |
| `MCP_SETTLE_POLL_CAP_MS` | `20000` ms | max total settle-poll duration (bounded) |

## Security

- `contextIsolation: true` — renderer isolated from Node
- `nodeIntegration: false` — renderer without `require()`
- `sandbox: false` — required for preload with `require('electron')`
- `contextBridge` — only way to expose API to renderer
- No `eval()` in renderer

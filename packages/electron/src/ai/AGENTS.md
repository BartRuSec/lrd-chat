# ai module

Purpose: pure LLM-communication mechanics — executing a streaming agentic turn, a generic
one-shot completion, request-building, the MCP tool-call bridge, plain-HTTP endpoint probes, and
the main process's OWNED backend connection state (`ai.connection.ts` — which models the
configured endpoint last reported, whether it is reachable, and the sequence token that keeps a
superseded check from settling stale state). No business decision about any domain lives here (see
"Invariants" below) — a caller that wants to use the model for something specific (e.g. a session
title) owns that decision itself and calls a generic capability this module exposes. Table-less:
no `ai.data.ts`.

## Public API (from `ai.ts` — the single entry point; never import
## `ai.request.ts` / `ai.completion.ts` / `ai.mcp.tools.ts` / `ai.stream.error.ts` /
## `ai.probes.ts` / `ai.types.ts` / `ai.connection.ts` directly, even though you can see them here)
- `runStreamTurn(params, send)` — executes one agentic streaming turn (the multi-step tool-calling
  loop), sending every envelope through the caller-supplied `send` sink. `round` and the `emit`
  closure that stamps it both live inside this one function — see "Known gotchas" for why that
  matters.
- `abortTurn(sessionId)` — aborts the in-flight turn for a session, a no-op if none is active.
- `abortAllTurns()` — aborts EVERY in-flight turn across all sessions and clears the registry —
  the app-quit path's counterpart, called by `main.ts`'s `before-quit` cleanup before
  `mcpManager.disconnectAll`, so no turn pushes IPC events or writes to the DB mid-teardown.
  No-op if nothing is active.
- `computeTurnRoundBudget(limits)` — the backstop round cap derived from per-server tool-call limits.
- `generateCompletion(params)` — re-exported from `ai.completion.ts`. A generic one-shot "ask the
  model, get text back" call (`generateText`, not `streamText`) — no knowledge of what the text is
  for.
- `toModelMessages`, `buildLanguageModel`, `buildReasoningProviderOptions` — re-exported from
  `ai.request.ts`. Request-building, shared by `runStreamTurn` and `generateCompletion`.
- `getModels()`, `testConnection(params)` — re-exported from
  `ai.probes.ts`. Plain HTTP probes with no `ai` SDK equivalent. `getModels` is zero-arg and internal (it is no IPC channel — the renderer reads the
  result through `ai:connectionState`) — it reads its own apiEndpoint/apiKey/apiType from the settings module; `testConnection`
  is the deliberate exception (explicit params — it probes the Settings panel's UNSAVED draft
  values, not the persisted ones).
- `refreshConnectionState()` — runs the connection check (validate the endpoint URL, probe
  `GET /models` via `getModels`, auto-select `selectedModel = models[0].id` when none is selected,
  publish the settled state and broadcast `data:changed` domain `models`). Fire-and-forget from
`main.ts` at startup, from `main.ts`'s `onConnectionSettingsChanged` wiring
   when a connection-relevant settings write commits (the trigger now comes
   through `settings.ts`'s hook, not a settings→ai import — see
   "Cross-module dependencies"), and from `runStreamTurn`'s catch on a
   non-abort stream error. Never throws — a probe failure settles the state to
   `disconnected`.
- `getConnectionState()` — zero-arg read of the CACHED state (`{ status, models }`, a copy) — the
  cheap read for `ai:connectionState`; it never probes.
- `checkConnection()` — triggers a fresh check and resolves with the state once it settles — the
  explicit re-check behind `ai:checkConnection` (model-selector refresh, the not-connected hint's
  retry, the Settings panel's endpoint-reset path).
- `AI_EVENTS` — this module's own `ai:*` IPC channel/handler pairs (`ai:testConnection`,
  `ai:connectionState`, `ai:checkConnection`), registered by
  `ipc/ipc.registry.ts` (see "IPC surface" below).

`ai.ts` directly implements `runStreamTurn`/`abortTurn`/`abortAllTurns`/
`computeTurnRoundBudget` (this module's primary job — executing and aborting a streaming turn);
everything else is a genuinely separate concern, kept private and re-exported.

## Data & persistence
None — table-less module.

## IPC surface
`ipc/` is a dumb registration loop — it owns no business logic, only wiring, registered from one
place: `ipc/ipc.registry.ts`'s `registerAllHandlers`. It registers this module's own `AI_EVENTS`
(`ai:testConnection`, `ai:connectionState`, `ai:checkConnection`) plus `sessions/sessions.ts`'s `SESSION_AI_EVENTS`
(`ai:generateTitle` — real implementer is `sessions/`, see "Invariants" below and
`sessions/AGENTS.md`'s IPC surface note for the same exception from the other side).
`ai:stream`/`ai:abortStream` are the two exceptions that stay hand-written inside
`registerAllHandlers` — they need `event.sender`/`ipcMain.on`, which the generic registry loop
doesn't support. Both are gated by the same fail-closed sender-frame check the loop applies
(`isTrustedSenderFrame` in `ipc.registry.ts`): a child-frame invocation is silently ignored
(early return — `ipcMain.on` has no rejection mechanism). `ai:stream` additionally validates its
payload shape (`validateStreamParams` in `ipc.registry.ts`) before handing it to `runStreamTurn`;
a malformed payload emits a single `error` `StreamEvent` (`kind: 'other'`) on the sender's
stream channel and returns without starting a turn. The handler also wraps `runStreamTurn` in a
try/catch BACKSTOP: an error that escapes the turn's OWN try/catch (e.g. the settings read at the
top of the turn, which runs before that try block) is logged through the `ipc` logger and settled
with a single `error` envelope (`kind: 'other'`) so the GUI never sits on 'Generating…'.
`runStreamTurn` already logs+emits for the failures it catches itself, so the backstop fires only
for the ones it does NOT — the two cannot overlap, hence no double-emit.

## Invariants / business rules
- **No domain knowledge lives in `ai/`.** Session-title generation used to be inline here; it moved
  to `sessions/sessions.titling.ts`, which calls this module's generic `generateCompletion`. Any
  future "use the model for X" feature follows the same pattern: the owning domain module calls a
  generic capability here, never the other way around. The import rule (made explicit in F4.2d,
  encoded in the root `eslint.config.mjs`, warn mode): `ai/` may import `mcp/` and `settings/`
  (and the leaves `notify/`, `logging/`, db-free modules — today the shared `types.ts`); it must
  NOT import `sessions/`, `messages/`, `categories/`, `classification/` or `ipc/`. Nothing in
  `settings/` or `mcp/` may import `ai/` (the settings side is enforced by F4.2c; the mcp side by
  the module-entry boundary).
- `runStreamTurn`'s `prepareStep` (via `ai.mcp.tools.ts`'s `activeToolNames`) is the PRIMARY
  per-server tool-call limit enforcement — stops offering an exhausted server's tools before the
  model can retry. `ai.mcp.tools.ts`'s `execute`-time rejection is a safety net only, for calls a
  model batches in parallel within one step (which `prepareStep` cannot see coming until the next
  step).
- `runStreamTurn`'s `timeout: { firstChunkMs }` bounds only how long it waits for the backend to
  start responding — never combine a whole-turn duration cap into `abortSignal`; that would silently
  kill any answer that takes longer than the budget to finish streaming, with no `done`/`error` sent.
- Anthropic rejects a custom `temperature`/`top_p` once extended thinking is explicitly enabled —
  `runStreamTurn` forces `temperature: 1` whenever `apiType === 'anthropic' && reasoningEnabled === true`.
- **The connection state is main-owned; the renderer is a read-only observer.** The state (and the
  sequence token that guards it) lives in `ai.connection.ts` precisely because a superseded
  check's late response must be discarded no matter which component triggered the newer check —
  a per-component hook cannot see across components. The renderer reads it through the
  `useConnection` hook (mount read + `data:changed` domain `models`) and the `checkConnection`
  IPC; it never probes on its own.
- **A stream error re-checks connectivity** — `runStreamTurn`'s catch (non-abort errors only)
  fires `void refreshConnectionState()`; the GUI observes the result through the `models`
  broadcast, not a returned value.
- **The auto-select write is the one place this module persists a setting**: when the probe
  returns models and `selectedModel` is empty, `refreshConnectionState` writes
  `selectedModel = models[0].id` through the PLAIN `updateSettings` (which skips the channel
  wrapper's broadcast) and then emits `notifyChanged('settings')` itself — otherwise every window
  keeps the stale `''` and the selector's persisted fallback never lands.
- **One turn per session, superseding the old one.** `runStreamTurn` keeps exactly one in-flight
  turn per session — `activeTurns` is keyed by `sessionId`, never `turnId`. When a second
  `ai:stream` arrives for a session that still has an active turn, `runStreamTurn` aborts the
  previous turn's controller explicitly before registering the new one. A bare
  `activeTurns.set` would overwrite the entry and orphan the old controller, leaving the older
  turn unabortable (its `ai:abortStream` could never find it). The older turn's own cleanup (the
  `turnId === turnId` guard in its `finally`) no-ops once the newer entry replaces it, so the new
  turn's handle survives.
- **A destroyed sender does NOT abort its turn.** The turn belongs to the main process, not to the
  window that started it. The `ai:stream` handler (`ipc/ipc.registry.ts`) only drops envelopes for
  a destroyed sender (a closed/hidden window mid-stream); the turn keeps generating and `turns/`
  persists its outcome, so the answer is in SQLite when a window next opens. Envelopes go to every open window, not just the initiating one (a reopened window rehydrates from `turns:getActive`).
- **`runStreamTurn` is wrapped by `turns/`.** `ai:stream` calls `turns/turns.ts`'s `runTurn`, which
  reduces the envelopes `runStreamTurn` emits, treats "returned without `done`/`error`" as an
  abort, persists the outcome and announces `settled`. `ai/` itself persists nothing and knows
  nothing about sessions/messages (F4.2d) — an abort stays silent here by design.

## Known gotchas
- **The round-stamping trap**: `round` (bumped on each `start-step`) and the `emit` closure that
  reads it to stamp every envelope both live inside `runStreamTurn` itself — including the
  tool-call/tool-result events `ai.mcp.tools.ts`'s `execute` emits through the SAME `emit` closure
  it's handed. If a future refactor ever separates where `round` is tracked from where `emit` is
  built, every envelope freezes at round 0, silently breaking the shared `turnReducer` (`@lrd-chat/shared/turn`) (which scopes
  preamble retraction by round). A regression test in `ipc/ipc.registry.test.ts`
  ("stamps every envelope with the round it was emitted in...") guards this specific failure mode —
  don't remove it when touching `runStreamTurn`.
- `ipc/ipc.registry.ts`'s `ai:stream` listener must stay an `async` function whose returned promise
  resolves only once `runStreamTurn` completes (not a fire-and-forget `void` call) —
  `ipc/ipc.registry.test.ts` calls `await handler(event, payload)` and relies on that to observe
  the turn's full effects. Electron
  itself never awaits an `ipcMain.on` listener's return value, so this only matters for testability,
  but breaking it silently makes every stream test resolve before the turn actually runs.
- `ai.types.ts` exists specifically to break a cycle: `ai.mcp.tools.ts` needs `StreamEmit`, which
  used to be defined in `ai.ts` itself (which also imports `buildAiSdkTools` from `ai.mcp.tools.ts`).
- `generateCompletion` doesn't default `temperature` — callers set their own default (titling uses
  0.3; a hypothetical streaming-adjacent caller might want something else). It DOES default
  `maxOutputTokens` to 4096, the same generic default `runStreamTurn` uses.

## Cross-module dependencies
- Calls into: `mcp/mcp.js` (`mcpManager`, for tool-call limits and — via `ai.mcp.tools.ts` — the
  actual tool bundle/calls); `settings/settings.js` (the connection state reads the settings
  store; `ai.connection.ts` also writes `selectedModel` on auto-select).
- Called by: `ipc/ipc.registry.ts`, `sessions/sessions.titling.ts` (`generateCompletion`),
  `main.ts` (the startup `void refreshConnectionState()`, the `onConnectionSettingsChanged`
  wiring of `refreshConnectionState` to `settings.ts`'s re-probe hook, and the `before-quit`
  cleanup's `abortAllTurns()` — turns are aborted FIRST, before MCP disconnect/DB close).
- **No settings→ai edge (F4.2c)**: the connection-relevant-write trigger used to be a
  `settings.ts` → `ai.ts` import — the old `settings.ts` → `ai.ts` → `ai.connection.ts` →
  `settings.ts` cycle, documented as a "deliberate" one. It is broken: `settings.ts` now fires
  its own `onConnectionSettingsChanged` hook (default no-op) from the `settings:update` /
  `settings:reset` channel wrappers when a connection-relevant key
  (`apiEndpoint` / `apiKey` / `apiType`) moved, and `main.ts` wires that hook to
  `refreshConnectionState()` at startup, before `registerAllHandlers()` — the same
  inverted-leaf pattern as `notify/` (F4.2b) and `logging/`'s
  `registerDebugSettingGetter`. The only remaining edge is `ai/` → `settings/` (reads + the
  auto-select `selectedModel` write) and it is one-way. Do not re-introduce a settings→ai
  import.
- Exceptions to "logic-to-logic only": none.

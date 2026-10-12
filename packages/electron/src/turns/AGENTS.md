# turns module

Purpose: owns the OUTCOME of one assistant generation turn in the main process — wraps the
streaming executor (`ai/`), reduces the same `StreamEnvelope`s the renderer sees, persists the
assistant row + stop/fail marker when the turn settles, tells the renderer it settled, and (on
success) runs session titling + category classification. It exists so SQLite really is the source
of truth: a closed window, a reload or an app quit no longer loses the answer. Table-less (writes
go through `messages/` and `sessions/`).

## Public API (from `turns.ts` — the single entry point; never import `turns.persist.ts` /
## `turns.post.ts` directly)
- `runTurn(params, send)` — runs one turn end to end and resolves when it has **settled**; never
  rejects. `params` is `ai/`'s `StreamTurnParams` plus optional `preparedTools` (tool calls that ran
  before the stream, `files:prepare`). `send` is the IPC sink; it must tolerate a destroyed window
  (events are dropped, the turn keeps going). Order of events on the wire: the usual stream events,
  then `done`/`error` (none for an abort), then **`settled`** (always last), then — only after a
  successful turn — `session-categorized` when classification assigned a category.
- `settleAllTurns()` — the quit path: `abortAllTurns()` then waits for every in-flight turn to
  persist its partial answer + stop marker. `main.ts` bounds the wait (`TURN_SETTLE_TIMEOUT_MS`)
  and runs it strictly before `closeDb()`.
- `getActiveTurns()` / `TURN_EVENTS` (`turns:getActive`) — snapshots (the reduced `TurnState`) of the turns still in flight, oldest first. A window opened or reopened mid-turn rehydrates from this: `chatStore.rehydrateTurns` (called by `useStreamEvents` right after it subscribes) installs them as open turns, lands on the generating session when nothing is selected, and the rest of the turn arrives as ordinary events. Events between the snapshot read and its installation can be missed in the live view; the final `done.content` / the persisted row are authoritative.
- `RunTurnParams` type.

## Settlement
1. `turn = withPreparedTools(createTurn(...))`; every envelope `runStreamTurn` emits is run through
   `applyStreamEvent` (`@lrd-chat/shared/turn`, the same pure reducer the renderer uses) and
   forwarded to `send`.
2. When `runStreamTurn` returns: status is `done`/`error` if that event was reduced, otherwise
   **`aborted`** (Stop, quit, or superseded by a newer turn for the session — `ai/` stays silent on
   abort by design).
3. `persistSettledTurn` (the policy table below), then `send(settled)`. Persistence strictly precedes
   `settled` — the renderer primes its messages cache on `settled`, so the rows must exist by then.
4. `done` only: `runPostTurnWork` (not awaited).

## Persistence policy (`turns.persist.ts`)
| outcome | assistant row | system row |
|---|---|---|
| done | full answer | — |
| aborted, some text/tools | partial (+ chips) | `⏹ Generation stopped` |
| aborted, nothing | — | `⏹ Generation stopped` |
| error, some text/tools | partial (+ chips) | `⚠ Generation failed` |
| error, nothing | — | `⚠ Generation failed` |

"Some text/tools" includes a turn that only produced tool chips. A tool still `calling` at settle is
persisted as `error` ("Interrupted before completion"). The model is `done.model`; an interrupted
turn falls back to the configured `selectedModel`. Markers are `STOPPED_MARKER`/`FAILED_MARKER` in
`@lrd-chat/shared/constants` (startup recovery appends the same stopped marker). A deleted session
is detected per write (`getSession`) — nothing is written for it. `notifyChanged('messages')` fires
after each write commits. Never throws: failures are logged.

## Post-turn work (`turns.post.ts`)
Gated on `isNewChatName(session.name)` (= "still the first exchange"): `classifySession` (not
awaited; emits `session-categorized` when it assigned) and a title — AI first
(`sessions` `generateSessionTitle`), `generateHeuristicTitle` fallback, never overwriting a name the
user set while the AI call ran; broadcasts `sessions` after the rename. Never throws.

## Invariants / business rules
- A turn belongs to the main process, not to the window that started it: a destroyed sender is not
  an abort. The `ai:stream` handler sends every envelope to the initiating window AND every other
  open window (deduplicated, destroyed ones skipped), so a window opened mid-turn follows along.
- `ai/` persists nothing and must not import this module or `sessions/`/`messages/` (F4.2d);
  `turns/` imports `ai/`, `sessions/`, `messages/`, `classification/`, `settings/`, `notify/`.
- Business modules must not import `ipc/`; `turns/` is registered by `ipc/ipc.registry.ts`'s
  hand-written `ai:stream` handler (needs `event.sender`).
- The renderer reacts to `settled` only (never to `done`/`error` alone) — see
  `gui/src/stores/chat/settleTurn.ts`. A turn stopped before its stream request reached main (still
  preparing attachments) never gets a `settled`; the renderer settles that one locally.

## Known gotchas
- Two reducers run on the same event stream (renderer for display, here for persistence). `done.content`
  is authoritative in both; keep the reducer in `shared/` — never fork it.
- `settled` carries no payload beyond `status`; anything the renderer needs for the toast (error
  kind/status) comes from the earlier `error` event it already reduced.

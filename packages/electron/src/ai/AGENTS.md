# ai module

Purpose: pure LLM-communication mechanics — executing a streaming agentic turn, a generic
one-shot completion, request-building, the MCP tool-call bridge, and plain-HTTP endpoint probes.
No business decision about any domain lives here (see "Invariants" below) — a caller that wants to
use the model for something specific (e.g. a session title) owns that decision itself and calls a
generic capability this module exposes. Table-less: no `ai.data.ts`.

## Public API (from `ai.ts` — the single entry point; never import
## `ai.modelMessages.ts` / `ai.completion.ts` / `ai.mcpToolSet.ts` / `ai.streamError.ts` /
## `ai.aiEndpointProbes.ts` / `ai.types.ts` directly, even though you can see them here)
- `runStreamTurn(params, send)` — executes one agentic streaming turn (the multi-step tool-calling
  loop), sending every envelope through the caller-supplied `send` sink. `round` and the `emit`
  closure that stamps it both live inside this one function — see "Known gotchas" for why that
  matters.
- `abortTurn(sessionId)` — aborts the in-flight turn for a session, a no-op if none is active.
- `computeTurnRoundBudget(limits)` — the backstop round cap derived from per-server tool-call limits.
- `generateCompletion(params)` — re-exported from `ai.completion.ts`. A generic one-shot "ask the
  model, get text back" call (`generateText`, not `streamText`) — no knowledge of what the text is
  for.
- `toModelMessages`, `buildLanguageModel`, `buildReasoningProviderOptions` — re-exported from
  `ai.modelMessages.ts`. Request-building, shared by `runStreamTurn` and `generateCompletion`.
- `getModels(apiEndpoint, apiKey?, apiType?)`, `testConnection(params)` — re-exported from
  `ai.aiEndpointProbes.ts`. Plain HTTP probes with no `ai` SDK equivalent.

`ai.ts` directly implements `runStreamTurn`/`abortTurn`/`computeTurnRoundBudget` (this module's
primary job — executing and aborting a streaming turn); everything else is a genuinely separate
concern, kept private and re-exported.

## Data & persistence
None — table-less module.

## IPC surface
Registered by `ipc/ai.ts` (`ai:stream`, `ai:abortStream`, `ai:generateTitle` — the last one is a
one-line delegation to `sessions/sessions.js`'s `generateSessionTitle`, see "Invariants" below) and
`ipc/aiEndpointProbes.ts` (`ai:getModels`, `ai:testConnection`). `ipc/aiEndpointProbes.ts`'s
`registerAIEndpointProbeHandlers()` is called directly from `main.ts`, not nested inside
`registerAIHandlers()` — a prior double-registration trap, fixed before this module's own split so
a stray revert can't silently reintroduce it.

## Invariants / business rules
- **No domain knowledge lives in `ai/`.** Session-title generation used to be inline here; it moved
  to `sessions/sessions.titling.ts`, which calls this module's generic `generateCompletion`. Any
  future "use the model for X" feature follows the same pattern: the owning domain module calls a
  generic capability here, never the other way around, and this module never imports from a domain
  module (`sessions/`, `categories/`, etc.).
- `runStreamTurn`'s `prepareStep` (via `ai.mcpToolSet.ts`'s `activeToolNames`) is the PRIMARY
  per-server tool-call limit enforcement — stops offering an exhausted server's tools before the
  model can retry. `ai.mcpToolSet.ts`'s `execute`-time rejection is a safety net only, for calls a
  model batches in parallel within one step (which `prepareStep` cannot see coming until the next
  step).
- `runStreamTurn`'s `timeout: { firstChunkMs }` bounds only how long it waits for the backend to
  start responding — never combine a whole-turn duration cap into `abortSignal`; that would silently
  kill any answer that takes longer than the budget to finish streaming, with no `done`/`error` sent.
- Anthropic rejects a custom `temperature`/`top_p` once extended thinking is explicitly enabled —
  `runStreamTurn` forces `temperature: 1` whenever `apiType === 'anthropic' && reasoningEnabled === true`.

## Known gotchas
- **The round-stamping trap**: `round` (bumped on each `start-step`) and the `emit` closure that
  reads it to stamp every envelope both live inside `runStreamTurn` itself — including the
  tool-call/tool-result events `ai.mcpToolSet.ts`'s `execute` emits through the SAME `emit` closure
  it's handed. If a future refactor ever separates where `round` is tracked from where `emit` is
  built, every envelope freezes at round 0, silently breaking the GUI's `turnReducer` (which scopes
  preamble retraction by round). A regression test in `ipc/ai.test.ts`
  ("stamps every envelope with the round it was emitted in...") guards this specific failure mode —
  don't remove it when touching `runStreamTurn`.
- `ipc/ai.ts`'s `ai:stream` listener must stay an `async` function whose returned promise resolves
  only once `runStreamTurn` completes (not a fire-and-forget `void` call) — `ipc/ai.test.ts` calls
  `await handler(event, payload)` and relies on that to observe the turn's full effects. Electron
  itself never awaits an `ipcMain.on` listener's return value, so this only matters for testability,
  but breaking it silently makes every stream test resolve before the turn actually runs.
- `ai.types.ts` exists specifically to break a cycle: `ai.mcpToolSet.ts` needs `StreamEmit`, which
  used to be defined in `ai.ts` itself (which also imports `buildAiSdkTools` from `ai.mcpToolSet.ts`).
- `generateCompletion` doesn't default `temperature` — callers set their own default (titling uses
  0.3; a hypothetical streaming-adjacent caller might want something else). It DOES default
  `maxOutputTokens` to 4096, the same generic default `runStreamTurn` uses.

## Cross-module dependencies
- Calls into: `mcp/mcp.js` (`mcpManager`, for tool-call limits and — via `ai.mcpToolSet.ts` — the
  actual tool bundle/calls).
- Called by: `ipc/ai.ts`, `ipc/aiEndpointProbes.ts`, `sessions/sessions.titling.ts`
  (`generateCompletion`).
- Exceptions to "logic-to-logic only": none.

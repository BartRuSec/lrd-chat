import { defineEvents } from '@lrd-chat/shared/ipc';
import { streamText, stepCountIs, isLoopFinished } from 'ai';
import type { ChatMessage, ApiType } from '../types.js';
import type { StreamEnvelope } from '@lrd-chat/shared/stream';
import { DEFAULT_API_TYPE, DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS } from '@lrd-chat/shared/constants';
import { mcpManager } from '../mcp/mcp.js';
import { buildAiSdkTools } from './ai.mcp.tools.js';
import { EmptyMessagesError, FirstChunkTimeoutError, assertUsableFinalStep, describeError, toStreamError } from './ai.stream.error.js';
import type { StreamEmit, ActiveTurn } from './ai.types.js';
import { toModelMessages, buildLanguageModel, buildReasoningProviderOptions } from './ai.request.js';
import { getModels, testConnection } from './ai.probes.js';
import { getSettings } from '../settings/settings.js';
import { resolveApiKey } from '../secrets/secrets.js';
import { getConnectionState, checkConnection, refreshConnectionState } from './ai.connection.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('ai');

/**
 * Entry point — the only file outside `ai/` anything may import for AI
 * logic. `runStreamTurn`/`abortTurn`/`abortAllTurns` (this module's primary
 * job — executing and aborting a streaming turn, one session at a time or
 * every session at once on quit) are implemented directly here; request-
 * building and the MCP tool-call bridge are genuinely separate concerns,
 * kept private and re-exported where another module needs them.
 * `AI_EVENTS` is this module's own `ai:*` IPC channel/handler list,
 * registered by `ipc/ipc.registry.ts`.
 */

const activeTurns: Map<string, ActiveTurn> = new Map();

/**
 * Rounds this turn may take — a backstop cap, not the primary limit
 * enforcement (see `prepareStep` in `runStreamTurn`, which stops offering an
 * exhausted server's tools before the budget matters). Worst case the model
 * round-robins across every exposed server, one call per step, until each
 * server independently hits its own limit, plus one final answer step:
 * `sum(limits) + 1`. Any unlimited (0) server lifts the cap entirely. No
 * tools → 1.
 */
export const computeTurnRoundBudget = (limits: Map<string, number>): number => {
  if (limits.size === 0) return 1;
  for (const limit of limits.values()) if (limit === 0) return Number.POSITIVE_INFINITY;
  let sum = 0;
  for (const limit of limits.values()) sum += limit;
  return sum + 1;
};

export interface StreamTurnParams {
  sessionId: string;
  turnId: string;
  messages: ChatMessage[];
  reasoningEnabled?: boolean;
}

/**
 * Executes one agentic streaming turn, sending every envelope through
 * `send` — `turns/`' job is to reduce/persist the turn, the IPC layer's only
 * to forward the envelope onto the wire channel (and drop it for a destroyed
 * sender — the turn itself keeps running); `round` (bumped on each
 * `start-step`) lives entirely in this function's closure, same as the
 * `emit` that stamps it, so there is no cross-file handoff for either to
 * drift out of sync.
 */
export const runStreamTurn = async (params: StreamTurnParams, send: (envelope: StreamEnvelope) => void): Promise<void> => {
  const { sessionId, turnId, messages, reasoningEnabled } = params;
  // Connection/generation settings are main-process-owned — read them from
  // the settings store here, not per-call from the renderer.
  const { apiEndpoint, temperature, maxTokens, selectedModel: model, apiKey, apiKeyExpression, apiType, firstChunkTimeoutSeconds } = getSettings();
  const firstChunkSeconds = firstChunkTimeoutSeconds ?? DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS;
  // Type guard: a missing/legacy value defaults to openai (backward compat).
  const type: ApiType = apiType || DEFAULT_API_TYPE;
  // Round = step index, bumped on the stream's `start-step` part — same
  // meaning `StreamEnvelope.round` always had, which `turnReducer` (GUI)
  // relies on to scope its preamble-retraction logic per round.
  let round = -1;
  const emit: StreamEmit = (streamEvent) => {
    send({ sessionId, turnId, round: Math.max(round, 0), event: streamEvent });
  };

  const fetchAbortController = new AbortController();
  // 'One turn per session': if a previous turn for this session is still
  // active, abort its controller explicitly before registering this one. A
  // bare `set` below would overwrite the map entry and orphan the old
  // controller, leaving the older turn unabortable (its `ai:abortStream`
  // could never find it again). The old turn's own cleanup (the `turnId ===
  // turnId` guard in its `finally`) no-ops once this entry replaces it, so
  // the new turn's handle survives.
  const supersededTurn = activeTurns.get(sessionId);
  if (supersededTurn) supersededTurn.controller.abort();
  // Registered for the whole turn — see `activeTurns`. Must happen before
  // the first await so a Stop arriving during attachment-less startup or
  // between rounds always finds an entry to abort.
  activeTurns.set(sessionId, { turnId, controller: fetchAbortController });

  try {
    if (messages.length === 0) {
      throw new EmptyMessagesError();
    }

    // MCP tools (if any connected server exposes them) drive `streamText`'s
    // own multi-step tool loop; with none connected the request carries no
    // `tools` key at all (same backward-compat intent as the old
    // `buildOpenAIRequestBody`).
    const { tools: mcpTools, activeToolNames } = buildAiSdkTools(emit);
    const hasTools = Object.keys(mcpTools).length > 0;

    // Per-turn round budget derived from the per-server tool-call limits
    // (0 = unlimited). Fresh each turn via `buildAiSdkTools`'s own closed-
    // over counters — the limit resets with the turn. This is now a
    // backstop, not the primary limit enforcement: `prepareStep` below
    // stops offering an exhausted server's tools to the model before it
    // can retry, so a legitimate multi-server turn should finish well
    // before this budget is ever reached.
    const roundBudget = computeTurnRoundBudget(mcpManager.getToolCallLimits());

    const languageModel = buildLanguageModel(type, apiEndpoint, await resolveApiKey({ apiKey, apiKeyExpression }), model);

    let reasoningStarted = false;
    let contentStarted = false;
    const startThinking = (): void => {
      if (reasoningStarted) return;
      reasoningStarted = true;
      emit({ type: 'thinking-start' });
    };
    const startContent = (): void => {
      if (contentStarted) return;
      contentStarted = true;
      if (reasoningStarted) emit({ type: 'thinking-end' });
    };

    const result = streamText({
      model: languageModel,
      messages: toModelMessages(messages),
      // Our `ChatMessage[]` history carries `system` inline (possibly more
      // than one, or after a `user` message) rather than as a separate
      // top-level instructions field — allow it rather than restructuring
      // the conversion.
      allowSystemInMessages: true,
      tools: hasTools ? mcpTools : undefined,
      // Narrows the tools offered each step to those whose server hasn't
      // hit its per-turn limit yet. Once every connected server is
      // exhausted this resolves to `[]`, which `ai` turns into no `tools`
      // key at all for that step's request — the model then necessarily
      // finishes with a non-tool-call reason and the loop ends there,
      // rather than the model retrying an exhausted tool and getting
      // rejected over and over until `stopWhen` finally cuts it off.
      prepareStep: hasTools
        ? () => {
            const activeTools = activeToolNames();
            return activeTools ? { activeTools } : {};
          }
        : undefined,
      stopWhen: roundBudget === Number.POSITIVE_INFINITY ? isLoopFinished() : stepCountIs(roundBudget),
      // Anthropic rejects a custom temperature (and top_p) whenever
      // extended thinking is explicitly enabled — it requires exactly 1.
      temperature: type === 'anthropic' && reasoningEnabled === true ? 1 : temperature ?? 0.7,
      maxOutputTokens: maxTokens ?? 4096,
      providerOptions: buildReasoningProviderOptions(type, reasoningEnabled, maxTokens ?? 4096),
      abortSignal: fetchAbortController.signal,
      // `firstChunkMs` (the user-editable response timeout) only bounds how
      // long we wait for the backend to start responding at all. A bare
      // `AbortSignal.timeout(...)` combined into `abortSignal` (tried
      // first) is WRONG here — it caps the WHOLE multi-round turn's total
      // generation time, silently killing any answer that takes longer
      // than 60s to finish streaming (no `done`, no `error` — the GUI just
      // spins on "Generating..." forever). `totalMs`/`stepMs`/`chunkMs` are
      // deliberately left unset — nothing should cap an in-progress stream
      // that is still receiving tokens.
      timeout: { firstChunkMs: firstChunkSeconds * 1000 },
    });

    for await (const part of result.fullStream) {
      if (fetchAbortController.signal.aborted) break;
      switch (part.type) {
        case 'start-step':
          round += 1;
          reasoningStarted = false;
          contentStarted = false;
          break;
        case 'reasoning-delta':
          startThinking();
          break;
        case 'text-delta':
          startContent();
          emit({ type: 'text-delta', text: part.text });
          break;
        case 'abort':
          // A user Stop tore the call down — `turns/` settles an abort itself
          // (persists the partial answer and announces `settled`), so nothing
          // more is sent from here. Without our own controller being aborted
          // it was the response timeout: report it as a failure, not a Stop.
          if (!fetchAbortController.signal.aborted) throw new FirstChunkTimeoutError(firstChunkSeconds);
          return;
        case 'error':
          throw part.error;
        default:
          break;
      }
    }

    // If aborted, don't send done — `turns/` settles it as aborted.
    if (fetchAbortController.signal.aborted) return;

    const finalStep = await result.finalStep;
    assertUsableFinalStep(finalStep);
    // Evidence for "the model announced a tool call and the turn just ended"
    // (see `Continue` in the GUI): a turn that ran tools and then finished
    // with a plain stop and NO tool-call part. The raw finish reason and the
    // (empty) tool-call list tell a model that stopped by itself apart from a
    // backend that dropped a call it could not parse.
    const steps = await result.steps;
    if (steps.length > 1 && finalStep.finishReason !== 'tool-calls') {
      log.warn('Turn ended after tool results without a further tool call', {
        sessionId,
        turnId,
        round,
        model,
        apiType: type,
        finishReason: finalStep.finishReason,
        rawFinishReason: finalStep.rawFinishReason,
        textLength: finalStep.text.length,
        reasoningLength: finalStep.reasoningText?.length ?? 0,
        toolCallParts: finalStep.toolCalls.length,
        endsWith: finalStep.text.slice(-80),
      });
    }
    const responseModel = finalStep.response?.modelId || model;
    const finalText = await result.text;
    emit({ type: 'done', content: finalText, model: responseModel });
  } catch (error) {
    const streamError = toStreamError(error);
    // An abort is a user action, not a failure: `turns/` settles it as
    // aborted, so nothing is reported for it here.
    if (streamError.kind === 'aborted' || fetchAbortController.signal.aborted) return;
    log.error('AI stream failed:', {
      kind: streamError.kind,
      status: streamError.status,
      sessionId,
      turnId,
      round,
      model,
      apiType: type,
      error: describeError(error),
    });
    emit({ type: 'error', ...streamError });
    // The backend may have gone away mid-session — re-check connectivity
    // (fire-and-forget; it broadcasts `models` when the check settles).
    void refreshConnectionState();
  } finally {
    // Only clear the entry if it is still ours — a later turn for the same
    // session must not have its abort handle removed by an older one.
    if (activeTurns.get(sessionId)?.turnId === turnId) activeTurns.delete(sessionId);
  }
};

/**
 * Aborts the whole TURN via its shared signal: the in-flight request, and
 * (between/inside tool calls) `streamText`'s own multi-step loop. A no-op
 * if the turn already finished or was never registered.
 */
export const abortTurn = (sessionId: string): void => {
  const turn = activeTurns.get(sessionId);
  if (!turn) return;
  turn.controller.abort();
  activeTurns.delete(sessionId);
};

/**
 * Aborts EVERY in-flight turn, across all sessions, and clears the registry
 * — the app-quit path's counterpart to `abortTurn` (one session). Each turn
 * settles through its own `finally` as usual — as an abort (no `done` is
 * emitted), which is all the GUI needs to know to stop generating.
 */
export const abortAllTurns = (): void => {
  for (const turn of activeTurns.values()) turn.controller.abort();
  activeTurns.clear();
};

export { toModelMessages, buildLanguageModel, buildReasoningProviderOptions } from './ai.request.js';
export { generateCompletion } from './ai.completion.js';
export { getModels, testConnection };
export { getConnectionState, checkConnection, refreshConnectionState } from './ai.connection.js';

/** This module's own `ai:*` IPC channel/handler pairs — `ai:stream`/`ai:abortStream` stay hand-written in `ipc/ipc.registry.ts` (they need `event.sender`/`ipcMain.on`). */
export const AI_EVENTS = defineEvents([
  { channel: 'ai:testConnection', handler: testConnection },
  { channel: 'ai:connectionState', handler: getConnectionState },
  { channel: 'ai:checkConnection', handler: checkConnection },
]);

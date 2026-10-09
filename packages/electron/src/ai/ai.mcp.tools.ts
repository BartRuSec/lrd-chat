import { tool, jsonSchema, type ToolSet } from 'ai';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN, mcpToolCallLimitMessage, mcpToolCallLimitHint } from '@lrd-chat/shared/constants';
import { mcpManager, outputCandidates, snapshotCandidates, detectProducedArtifacts } from '../mcp/mcp.js';
import type { StreamEmit } from './ai.types.js';

/**
 * Adapts `mcpManager.getLlmToolsBundle()` (OpenAI-function-calling shape,
 * shared with the plain HTTP paths) into an `ai` SDK `ToolSet` for
 * `streamText`. `mcp.manager.ts` itself is untouched — this is the only place
 * that needs to know about the `ai` SDK's tool shape.
 *
 * Built fresh per turn (mirrors the old per-turn `callsPerServer` map in
 * `ai.ts`): the per-server call counter is turn-scoped state closed over by
 * each tool's `execute`, so limits reset exactly when a turn starts, not
 * when the process starts.
 *
 * All user-facing events for a tool call (open/settle, plus any artifact it
 * produced) are emitted from inside `execute` rather than by reading
 * `tool-call`/`tool-result` parts off `streamText`'s `fullStream` — `execute`
 * is the only place that has the before/after snapshot needed for artifact
 * detection anyway, and emitting the same way `ai.ts`'s old round loop did
 * keeps the `StreamEvent` timing identical.
 */
export interface McpAiTools {
  tools: ToolSet;
  /**
   * Qualified tool names still callable given the calls made so far this
   * turn, or `undefined` when no server is exhausted yet (the common case —
   * lets a caller treat it as "no `activeTools` override needed"). Read by
   * `ai.ts`'s `prepareStep` before every step so an exhausted server's tools
   * stop being offered to the model — the primary limit-enforcement path.
   * The `execute`-time rejection below is now only a safety net for calls
   * made in parallel within a single step, which `prepareStep` cannot see
   * coming.
   */
  activeToolNames: () => string[] | undefined;
}

export const buildAiSdkTools = (emit: StreamEmit): McpAiTools => {
  const { tools, toolToServer } = mcpManager.getLlmToolsBundle();
  const callLimits = mcpManager.getToolCallLimits();
  const callsPerServer = new Map<string, number>();
  const toolServerIds = new Map<string, string>();

  const toolSet: ToolSet = {};
  for (const fn of tools) {
    const qualifiedName = fn.function.name;
    const route = toolToServer.get(qualifiedName);
    const serverName = route?.name ?? 'unknown';
    const serverId = route?.serverId ?? 'unknown';
    const displayToolName = route?.originalName ?? qualifiedName;
    toolServerIds.set(qualifiedName, serverId);
    const serverLimit = callLimits.get(serverId) ?? MCP_DEFAULT_TOOL_CALLS_PER_TURN;
    // Told upfront so the model doesn't have to discover the budget by
    // getting a call rejected — this is what actually keeps a model from
    // firing off more parallel calls in one step than the limit allows,
    // since the reactive rejection below can only catch that after the
    // fact (see McpAiTools' doc comment).
    const description = serverLimit > 0
      ? `${fn.function.description ?? ''}${mcpToolCallLimitHint(serverLimit)}`.trim()
      : fn.function.description;

    toolSet[qualifiedName] = tool({
      description,
      inputSchema: jsonSchema(fn.function.parameters ?? { type: 'object', properties: {} }),
      execute: async (args: unknown, { toolCallId, abortSignal }) => {
        emit({ type: 'tool-call', callId: toolCallId, toolName: displayToolName, serverName });

        const used = callsPerServer.get(serverId) ?? 0;
        if (serverLimit > 0 && used >= serverLimit) {
          // Over the per-server per-turn limit: don't execute, but report it
          // — the model needs the feedback to wrap the turn up. Does NOT
          // increment the counter. `status: 'limited'` (not 'error') so the
          // GUI doesn't render this as a crash — this is the safety net for
          // a model that batches more parallel calls in one step than the
          // limit allows, which `prepareStep` (ai.ts) cannot prevent ahead
          // of time; it is expected to fire routinely, not just rarely.
          const errMsg = mcpToolCallLimitMessage(serverName, serverLimit);
          emit({ type: 'tool-result', callId: toolCallId, toolName: displayToolName, serverName, status: 'limited', error: errMsg });
          return `[Tool error] ${errMsg}`;
        }
        callsPerServer.set(serverId, used + 1);

        const toolArgs = (args ?? {}) as Record<string, unknown>;
        try {
          // The app dictates no output directory, so a produced file is
          // noticed only where the model itself said it would write.
          const candidates = outputCandidates(toolArgs);
          const before = snapshotCandidates(candidates);
          // The turn's abortSignal goes into `callTool` so a Stop cancels
          // the underlying MCP request instead of letting it run out
          // `MCP_TOOL_CALL_TIMEOUT`; an aborted call settles with the
          // aborted marker (resolved, never thrown).
          const result = await mcpManager.callTool(qualifiedName, toolArgs, abortSignal);
          // Stop pressed while the tool was running: the turn is over, so
          // neither the result nor any artifact is reported. Whatever we
          // return here is discarded — `streamText`'s own abort handling
          // tears the call down.
          if (abortSignal?.aborted) return result;
          for (const artifact of detectProducedArtifacts(candidates, before)) {
            emit({ type: 'artifact', ...artifact });
          }
          emit({ type: 'tool-result', callId: toolCallId, toolName: displayToolName, serverName, status: 'done', result });
          return result;
        } catch (error) {
          if (abortSignal?.aborted) return '';
          const errMsg = error instanceof Error ? error.message : String(error);
          emit({ type: 'tool-result', callId: toolCallId, toolName: displayToolName, serverName, status: 'error', error: errMsg });
          return `[Tool error] ${errMsg}`;
        }
      },
    });
  }

  const activeToolNames = (): string[] | undefined => {
    let anyExhausted = false;
    for (const [serverId, limit] of callLimits) {
      if (limit > 0 && (callsPerServer.get(serverId) ?? 0) >= limit) {
        anyExhausted = true;
        break;
      }
    }
    if (!anyExhausted) return undefined;
    return Object.keys(toolSet).filter((name) => {
      const serverId = toolServerIds.get(name) ?? 'unknown';
      const limit = callLimits.get(serverId) ?? MCP_DEFAULT_TOOL_CALLS_PER_TURN;
      return !(limit > 0 && (callsPerServer.get(serverId) ?? 0) >= limit);
    });
  };

  return { tools: toolSet, activeToolNames };
};

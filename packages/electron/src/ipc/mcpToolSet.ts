import { tool, jsonSchema, type ToolSet } from 'ai';
import { MCP_DEFAULT_TOOL_CALLS_PER_TURN, mcpToolCallLimitMessage } from '@lrdchat/constants';
import { mcpManager } from '../mcp/manager.js';
import { outputCandidates, snapshotCandidates, detectProducedArtifacts } from '../mcp/artifacts.js';
import type { StreamEmit } from './ai.js';

/**
 * Adapts `mcpManager.getLlmToolsBundle()` (OpenAI-function-calling shape,
 * shared with the plain HTTP paths) into an `ai` SDK `ToolSet` for
 * `streamText`. `manager.ts` itself is untouched — this is the only place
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
export const buildAiSdkTools = (emit: StreamEmit): ToolSet => {
  const { tools, toolToServer } = mcpManager.getLlmToolsBundle();
  const callLimits = mcpManager.getToolCallLimits();
  const callsPerServer = new Map<string, number>();

  const toolSet: ToolSet = {};
  for (const fn of tools) {
    const qualifiedName = fn.function.name;
    const route = toolToServer.get(qualifiedName);
    const serverName = route?.name ?? 'unknown';
    const serverId = route?.serverId ?? 'unknown';
    const displayToolName = route?.originalName ?? qualifiedName;

    toolSet[qualifiedName] = tool({
      description: fn.function.description,
      inputSchema: jsonSchema(fn.function.parameters ?? { type: 'object', properties: {} }),
      execute: async (args: unknown, { toolCallId, abortSignal }) => {
        emit({ type: 'tool-call', callId: toolCallId, toolName: displayToolName, serverName });

        const limit = callLimits.get(serverId) ?? MCP_DEFAULT_TOOL_CALLS_PER_TURN;
        const used = callsPerServer.get(serverId) ?? 0;
        if (limit > 0 && used >= limit) {
          // Over the per-server per-turn limit: don't execute, but report it
          // — the model needs the feedback to wrap the turn up. Does NOT
          // increment the counter.
          const errMsg = mcpToolCallLimitMessage(serverName, limit);
          emit({ type: 'tool-result', callId: toolCallId, toolName: displayToolName, serverName, status: 'error', error: errMsg });
          return `[Tool error] ${errMsg}`;
        }
        callsPerServer.set(serverId, used + 1);

        const toolArgs = (args ?? {}) as Record<string, unknown>;
        try {
          // The app dictates no output directory, so a produced file is
          // noticed only where the model itself said it would write.
          const candidates = outputCandidates(toolArgs);
          const before = snapshotCandidates(candidates);
          const result = await mcpManager.callTool(qualifiedName, toolArgs);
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
  return toolSet;
};

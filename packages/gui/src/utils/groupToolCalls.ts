import type { ToolCallDisplay } from '@lrd-chat/shared/turn';

/** One server's calls, in the chronological order they happened. */
export interface ServerCallGroup {
  serverName: string;
  calls: ToolCallDisplay[];
}

/** Status breakdown for an aggregate chip: counts plus the overall color/icon it drives. */
export interface StatusCounts {
  /**
   * An in-flight call always wins (the group isn't settled yet). Otherwise
   * green as long as ANY call in the group succeeded — the group chip answers
   * "did calling this MCP server work at all", not "did every single call
   * succeed". Red only when at least one call genuinely failed and none
   * succeeded; amber ('limited') when every remaining call was blocked by
   * the turn budget rather than failing outright.
   */
  status: ToolCallDisplay['status'];
  successCount: number;
  errorCount: number;
  limitedCount: number;
  callingCount: number;
  total: number;
}

export const summarizeStatus = (calls: ToolCallDisplay[]): StatusCounts => {
  let successCount = 0;
  let errorCount = 0;
  let limitedCount = 0;
  let callingCount = 0;
  for (const call of calls) {
    if (call.status === 'calling') callingCount += 1;
    else if (call.status === 'error') errorCount += 1;
    else if (call.status === 'limited') limitedCount += 1;
    else successCount += 1;
  }
  const status: ToolCallDisplay['status'] =
    callingCount > 0 ? 'calling'
    : successCount > 0 ? 'done'
    : errorCount > 0 ? 'error'
    : limitedCount > 0 ? 'limited'
    : 'error';
  return { status, successCount, errorCount, limitedCount, callingCount, total: calls.length };
};

/**
 * Groups a turn's flat tool-call list by server, preserving each server's
 * calls in the exact order they happened (NOT re-grouped by tool name —
 * a server calling search, fetch, search again must read as search, fetch,
 * search, not search(2) then fetch(1), or the call order is lost). Servers
 * are ordered by first appearance (`Map` iteration order).
 */
export const groupCallsByServer = (calls: ToolCallDisplay[]): ServerCallGroup[] => {
  const byServer = new Map<string, ToolCallDisplay[]>();
  for (const call of calls) {
    const existing = byServer.get(call.serverName);
    if (existing) existing.push(call);
    else byServer.set(call.serverName, [call]);
  }
  return [...byServer.entries()].map(([serverName, serverCalls]) => ({ serverName, calls: serverCalls }));
};

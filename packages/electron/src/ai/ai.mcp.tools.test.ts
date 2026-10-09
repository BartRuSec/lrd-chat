import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mcpToolCallLimitMessage, mcpToolCallLimitHint } from '@lrd-chat/shared/constants';
import type { StreamEvent } from '@lrd-chat/shared/stream';
import type { ToolSet } from 'ai';

const mockMcpManager = {
  getLlmToolsBundle: vi.fn(),
  callTool: vi.fn(),
  getToolCallLimits: vi.fn(),
};

interface ProducedArtifact {
  filename: string;
  mimeType: string;
  size: number;
  path: string;
}

const mockArtifacts = {
  outputCandidates: vi.fn((_args: Record<string, unknown>): string[] => []),
  snapshotCandidates: vi.fn((_candidates: string[]): Map<string, number> => new Map()),
  detectProducedArtifacts: vi.fn((_candidates: string[], _before: Map<string, number>): ProducedArtifact[] => []),
};

vi.mock('../mcp/mcp.js', () => ({ mcpManager: mockMcpManager, ...mockArtifacts }));

const { buildAiSdkTools } = await import('./ai.mcp.tools.js');

const route = (serverId: string, originalName: string, name: string) => ({ serverId, originalName, name });

/** Extracts the (single) `execute` for a qualified tool name, typed loosely — this is a test-only shape cast. */
const executeOf = (toolSet: ToolSet, name: string) =>
  (toolSet[name] as unknown as { execute: (input: unknown, options: { toolCallId: string; abortSignal?: AbortSignal }) => Promise<unknown> }).execute;

describe('buildAiSdkTools', () => {
  let events: StreamEvent[];
  const emit = (e: StreamEvent) => events.push(e);

  beforeEach(() => {
    vi.clearAllMocks();
    events = [];
    mockArtifacts.outputCandidates.mockReturnValue([]);
    mockArtifacts.snapshotCandidates.mockReturnValue(new Map());
    mockArtifacts.detectProducedArtifacts.mockReturnValue([]);
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 0]]));
  });

  it('builds one tool per bundle entry, keyed by the qualified name', () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', description: 'echoes', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    const { tools: toolSet } = buildAiSdkTools(emit);
    expect(Object.keys(toolSet)).toEqual(['echo_server__echo']);
  });

  it('execute emits tool-call then tool-result and forwards args to mcpManager.callTool', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    mockMcpManager.callTool.mockResolvedValue('42');

    const { tools: toolSet } = buildAiSdkTools(emit);
    const result = await executeOf(toolSet, 'echo_server__echo')({ a: 1 }, { toolCallId: 'call_1' });

    expect(result).toBe('42');
    // No abortSignal in the execute options → `undefined` is threaded as the
    // third arg (the manager treats that as "no abort source").
    expect(mockMcpManager.callTool).toHaveBeenCalledWith('echo_server__echo', { a: 1 }, undefined);
    expect(events).toEqual([
      { type: 'tool-call', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server' },
      { type: 'tool-result', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server', status: 'done', result: '42' },
    ]);
  });

  it('a tool that throws emits a tool-result error and returns a [Tool error] string (never rejects)', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    mockMcpManager.callTool.mockRejectedValue(new Error('boom'));

    const { tools: toolSet } = buildAiSdkTools(emit);
    const result = await executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: 'call_1' });

    expect(result).toBe('[Tool error] boom');
    expect(events[1]).toEqual({ type: 'tool-result', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server', status: 'error', error: 'boom' });
  });

  it('emits an artifact event when detectProducedArtifacts reports one', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'writer__save', parameters: { type: 'object' } } }],
      toolToServer: new Map([['writer__save', route('srv-1', 'save', 'Writer')]]),
    });
    mockMcpManager.callTool.mockResolvedValue('saved');
    mockArtifacts.detectProducedArtifacts.mockReturnValue([
      { filename: 'out.pdf', mimeType: 'application/pdf', size: 10, path: '/tmp/out.pdf' },
    ]);

    const { tools: toolSet } = buildAiSdkTools(emit);
    await executeOf(toolSet, 'writer__save')({ output_path: '/tmp/out.pdf' }, { toolCallId: 'call_1' });

    expect(mockArtifacts.outputCandidates).toHaveBeenCalledWith({ output_path: '/tmp/out.pdf' });
    expect(events).toContainEqual({ type: 'artifact', filename: 'out.pdf', mimeType: 'application/pdf', size: 10, path: '/tmp/out.pdf' });
  });

  it('per-server limit: rejects without calling the tool once the limit is reached, and does not increment further', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 1]]));
    mockMcpManager.callTool.mockResolvedValue('x');

    const { tools: toolSet } = buildAiSdkTools(emit);
    const execute = executeOf(toolSet, 'echo_server__echo');

    const r1 = await execute({}, { toolCallId: 'call_1' });
    const r2 = await execute({}, { toolCallId: 'call_2' });
    const r3 = await execute({}, { toolCallId: 'call_3' });

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(1); // only call_1 executed
    expect(r1).toBe('x');
    expect(r2).toBe(`[Tool error] ${mcpToolCallLimitMessage('Echo Server', 1)}`);
    expect(r3).toBe(`[Tool error] ${mcpToolCallLimitMessage('Echo Server', 1)}`);
    const results = events.filter((e) => e.type === 'tool-result');
    expect(results.map((r) => r.status)).toEqual(['done', 'limited', 'limited']);
  });

  describe('tool description limit hint', () => {
    it('appends the limit hint when the server has a finite limit', () => {
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', description: 'echoes', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
      });
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 2]]));

      const { tools: toolSet } = buildAiSdkTools(emit);
      const description = (toolSet['echo_server__echo'] as unknown as { description?: string }).description;
      expect(description).toBe(`echoes${mcpToolCallLimitHint(2)}`);
    });

    it('leaves the description untouched for an unlimited (limit 0) server', () => {
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', description: 'echoes', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
      });
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 0]]));

      const { tools: toolSet } = buildAiSdkTools(emit);
      const description = (toolSet['echo_server__echo'] as unknown as { description?: string }).description;
      expect(description).toBe('echoes');
    });
  });

  describe('activeToolNames', () => {
    it('returns undefined before any calls and while under the limit', async () => {
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
      });
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 2]]));
      mockMcpManager.callTool.mockResolvedValue('x');

      const { tools: toolSet, activeToolNames } = buildAiSdkTools(emit);
      expect(activeToolNames()).toBeUndefined();

      await executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: 'call_1' });
      expect(activeToolNames()).toBeUndefined(); // 1 used of 2 — still under the limit
    });

    it('excludes the exhausted server once used >= limit', async () => {
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
      });
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 1]]));
      mockMcpManager.callTool.mockResolvedValue('x');

      const { tools: toolSet, activeToolNames } = buildAiSdkTools(emit);
      await executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: 'call_1' });

      expect(activeToolNames()).toEqual([]);
    });

    it('stays undefined forever for an unlimited (limit 0) server', async () => {
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
      });
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 0]]));
      mockMcpManager.callTool.mockResolvedValue('x');

      const { tools: toolSet, activeToolNames } = buildAiSdkTools(emit);
      for (let i = 0; i < 20; i += 1) {
        await executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: `call_${i}` });
      }

      expect(activeToolNames()).toBeUndefined();
    });
  });

  it('a call still in flight when the turn aborts settles quietly — no tool-result, no artifact', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    let resolveCall: (value: string) => void = () => {};
    mockMcpManager.callTool.mockImplementation(() => new Promise<string>((resolve) => { resolveCall = resolve; }));

    const { tools: toolSet } = buildAiSdkTools(emit);
    const controller = new AbortController();
    const pending = executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: 'call_1', abortSignal: controller.signal });

    controller.abort();
    resolveCall('42');
    await pending;

    // Only the initial tool-call (opened before the abort) was emitted.
    expect(events).toEqual([{ type: 'tool-call', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server' }]);
  });

  it('threads the turn abortSignal into mcpManager.callTool — a Stop cancels the MCP request and settles quietly', async () => {
    // Mirrors `MCP_TOOL_CALL_ABORTED` from mcp/mcp.manager.ts (the real
    // manager settles an aborted call with this marker — resolved, never
    // thrown).
    const ABORTED = '[Tool call aborted]';
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    mockMcpManager.callTool.mockImplementation(
      (_name: string, _args: Record<string, unknown>, signal?: AbortSignal) =>
        new Promise<string>((resolve) => {
          if (signal?.aborted) {
            resolve(ABORTED);
            return;
          }
          signal?.addEventListener('abort', () => resolve(ABORTED), { once: true });
        }),
    );

    const { tools: toolSet } = buildAiSdkTools(emit);
    const controller = new AbortController();
    const pending = executeOf(toolSet, 'echo_server__echo')({}, { toolCallId: 'call_1', abortSignal: controller.signal });
    const assertion = expect(pending).resolves.toBe(ABORTED);

    controller.abort();
    await assertion;

    // The turn's signal reached the MCP tool call — a Stop cancels the
    // underlying request; it does not wait out MCP_TOOL_CALL_TIMEOUT.
    expect(mockMcpManager.callTool).toHaveBeenCalledWith('echo_server__echo', {}, controller.signal);
    // Settled quietly: only the initial tool-call — no tool-result, no
    // artifact, no error toast.
    expect(events).toEqual([{ type: 'tool-call', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server' }]);
  });

  it('builds fresh per-server counters per call — a new buildAiSdkTools() call resets the limit', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
      toolToServer: new Map([['echo_server__echo', route('srv-1', 'echo', 'Echo Server')]]),
    });
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 1]]));
    mockMcpManager.callTool.mockResolvedValue('x');

    await executeOf(buildAiSdkTools(emit).tools, 'echo_server__echo')({}, { toolCallId: 'call_1' });
    const secondTurnResult = await executeOf(buildAiSdkTools(emit).tools, 'echo_server__echo')({}, { toolCallId: 'call_2' });

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(2);
    expect(secondTurnResult).toBe('x');
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as os from 'os';
import { MCP_CONNECT_TIMEOUT, MCP_TOOL_CALL_TIMEOUT } from '@lrd-chat/shared/constants';
import type { McpServer } from '../types.js';

interface MockClientInstance {
  connect: ReturnType<typeof vi.fn>;
  listTools: ReturnType<typeof vi.fn>;
  callTool: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  onclose: (() => void) | undefined;
  onerror: ((error: Error) => void) | undefined;
}


// vi.hoisted runs before the mock factories (which are hoisted above imports).
const { mockInstances, mockState } = vi.hoisted(() => ({
  mockInstances: [] as unknown[],
  mockState: {
    connectImpl: undefined as undefined | (() => Promise<unknown>),
    listToolsImpl: undefined as undefined | (() => Promise<unknown>),
    callToolImpl: undefined as
      | undefined
      | ((params: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>),
  },
}));

vi.mock('@modelcontextprotocol/sdk/client', () => {
  class MockClient {
    onclose: (() => void) | undefined;
    onerror: ((error: Error) => void) | undefined;
    connect = vi.fn(async (): Promise<unknown> => {
      if (mockState.connectImpl) return mockState.connectImpl();
      return undefined;
    });
    listTools = vi.fn(async (): Promise<unknown> => {
      if (mockState.listToolsImpl) return mockState.listToolsImpl();
      return { tools: [] };
    });
    // Takes the full SDK shape (params, resultSchema, options) and hands
    // params + options to the fake impl, so an impl can see the request
    // options — e.g. the abort `signal`.
    callTool = vi.fn(
      async (params: unknown, _resultSchema?: unknown, options?: { signal?: AbortSignal }): Promise<unknown> => {
        if (mockState.callToolImpl) return mockState.callToolImpl(params, options);
        return { content: [{ type: 'text', text: 'ok' }] };
      },
    );
    close = vi.fn(async () => undefined);
    constructor(_clientInfo: unknown) {
      mockInstances.push(this);
    }
  }
  return { Client: MockClient };
});

const { mockTls, mockSetPinnedKey } = vi.hoisted(() => ({
  mockTls: {
    presented: undefined as string | undefined,
    change: undefined as { pinned: string; presented: string } | undefined,
  },
  mockSetPinnedKey: vi.fn(),
}));

vi.mock('./mcp.tls.js', () => ({
  createPinningFetch: vi.fn(() => ({
    fetch: 'pinning-fetch',
    presented: () => mockTls.presented,
    change: () => mockTls.change,
    close: vi.fn(async () => undefined),
  })),
}));
const mockEnvBlocklist = vi.hoisted(() => ({ value: 'LRD_TEST_API_TOKEN, AWS_*' }));
vi.mock('./mcp.data.js', () => ({ setPinnedKey: mockSetPinnedKey, getMcpEnvBlocklist: () => mockEnvBlocklist.value }));

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: vi.fn(() => ({ kind: 'stdio' })),
}));

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: vi.fn(() => ({ kind: 'http' })),
}));

// setStatus broadcasts `data:changed` — with no open windows in the test
// env the broadcast is a no-op.
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getVersion: () => '1.2.3' },
}));

const { McpManager, MCP_TOOL_CALL_ABORTED } = await import('./mcp.manager.js');
const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

const stdioServer = (over: Partial<McpServer> = {}): McpServer => ({
  id: 'srv-1',
  name: 'My Server',
  type: 'stdio',
  command: 'node server.js',
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const httpServer = (over: Partial<McpServer> = {}): McpServer => ({
  id: 'srv-http',
  name: 'Web',
  type: 'http',
  url: 'https://mcp.example.com/sse',
  headers: { Authorization: 'Bearer token' },
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const twoToolList = (): Promise<unknown> =>
  Promise.resolve({
    tools: [
      { name: 'echo', description: 'echoes input', inputSchema: { type: 'object', properties: {} } },
      { name: 'greet', inputSchema: { type: 'object', properties: {} } },
    ],
  });

/**
 * Puts `client.connect` in per-call gated mode: every attempt hangs until
 * its gate is released, so a test can interleave settlements across
 * concurrent attempts (stale/successor order) instead of racing real timers.
 * Returns one release function per attempt, in attempt order.
 */
const gatedConnect = (): Array<() => void> => {
  const gates: Array<() => void> = [];
  mockState.connectImpl = () =>
    new Promise<unknown>((resolve) => {
      gates.push(() => resolve(undefined));
    });
  return gates;
};

const lastClient = (): MockClientInstance => mockInstances[mockInstances.length - 1] as MockClientInstance;

describe('McpManager', () => {
  let manager: InstanceType<typeof McpManager>;

  beforeEach(() => {
    manager = new McpManager();
    mockInstances.length = 0;
    mockState.connectImpl = undefined;
    mockState.listToolsImpl = undefined;
    mockState.callToolImpl = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('connect', () => {
    it('stdio: builds StdioClientTransport from the parsed command line', async () => {
      mockState.listToolsImpl = twoToolList;
      const status = await manager.connect(stdioServer());
      // `env` is added to the constructor argument — assert the rest with
      // objectContaining (exact deep-equality would fail on the env key).
      expect(StdioClientTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'node',
          args: ['server.js'],
          env: expect.objectContaining({ PATH: expect.stringContaining(process.env.PATH ?? '') }),
        }),
      );
      expect(status.status).toBe('connected');
      expect(status.tools).toHaveLength(2);
      expect(status.tools?.[0]).toEqual({
        name: 'echo',
        description: 'echoes input',
        inputSchema: { type: 'object', properties: {} },
      });
    });

    it('stdio: explicit args take precedence over re-parsing the command', async () => {
      await manager.connect(stdioServer({ command: 'node server.js', args: ['a.js', '--flag'] }));
      expect(StdioClientTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          command: 'node',
          args: ['a.js', '--flag'],
          env: expect.objectContaining({ PATH: expect.stringContaining(process.env.PATH ?? '') }),
        }),
      );
    });

    it('http: builds StreamableHTTPClientTransport with URL + request headers', async () => {
      await manager.connect(httpServer());
      // Exact match still holds — the http branch is byte-identical (no env).
      expect(StreamableHTTPClientTransport).toHaveBeenCalledWith(
        new URL('https://mcp.example.com/sse'),
        { requestInit: { headers: { Authorization: 'Bearer token' } } },
      );
    });

    it('stdio: passes the process env through minus secrets (toolchain vars reach the server)', async () => {
      process.env.LRD_TEST_JAVA_HOME = '/jdk';
      process.env.LRD_TEST_API_TOKEN = 'should-not-leak';
      process.env.AWS_LRD_TEST = 'should-not-leak';
      try {
        mockState.listToolsImpl = twoToolList;
        const status = await manager.connect(stdioServer({ env: { FOO: 'bar' } }));
        const stdioCalls = vi.mocked(StdioClientTransport).mock.calls;
        const arg = stdioCalls[stdioCalls.length - 1]?.[0] as { env: Record<string, string> };
        expect(arg.env.FOO).toBe('bar');
        expect(arg.env.PATH).toBe(process.env.PATH ?? '');
        expect(arg.env.LRD_TEST_JAVA_HOME).toBe('/jdk');
        expect(arg.env.LRD_TEST_API_TOKEN).toBeUndefined();
        expect(arg.env.AWS_LRD_TEST).toBeUndefined();
        expect(status.status).toBe('connected');
      } finally {
        delete process.env.LRD_TEST_JAVA_HOME;
        delete process.env.LRD_TEST_API_TOKEN;
        delete process.env.AWS_LRD_TEST;
      }
    });

    it('stdio: expands ~ in the command, args and env values', async () => {
      await manager.connect(stdioServer({ command: '~/bin/tool', args: ['~/data', '--x=~'], env: { PATH: '~/bin:/usr/bin' } }));
      const stdioCalls = vi.mocked(StdioClientTransport).mock.calls;
      const arg = stdioCalls[stdioCalls.length - 1]?.[0] as { command: string; args: string[]; env: Record<string, string> };
      expect(arg.command).toBe(`${os.homedir()}/bin/tool`);
      expect(arg.args).toEqual([`${os.homedir()}/data`, '--x=~']);
      expect(arg.env.PATH).toBe(`${os.homedir()}/bin:/usr/bin`);
    });

    it('stdio: a server env PATH overrides the process PATH', async () => {
      await manager.connect(stdioServer({ env: { PATH: '/custom/bin' } }));
      const stdioCalls = vi.mocked(StdioClientTransport).mock.calls;
      const arg = stdioCalls[stdioCalls.length - 1]?.[0] as { env: Record<string, string> };
      expect(arg.env.PATH).toBe('/custom/bin');
    });

    it('http: apiKey becomes the Authorization Bearer header (no legacy headers)', async () => {
      await manager.connect(httpServer({ headers: undefined, apiKey: 'sk-123' }));
      expect(StreamableHTTPClientTransport).toHaveBeenCalledWith(
        new URL('https://mcp.example.com/sse'),
        { requestInit: { headers: { Authorization: 'Bearer sk-123' } } },
      );
    });

    it('http: apiKey wins over a legacy custom Authorization header', async () => {
      await manager.connect(httpServer({ headers: { Authorization: 'Bearer old' }, apiKey: 'sk-new' }));
      expect(StreamableHTTPClientTransport).toHaveBeenCalledWith(
        new URL('https://mcp.example.com/sse'),
        { requestInit: { headers: { Authorization: 'Bearer sk-new' } } },
      );
    });

    it('http: apiKeyExpression resolves at connect and wins over the literal apiKey', async () => {
      process.env.LRD_TEST_MCP_KEY = 'from-env';
      try {
        await manager.connect(httpServer({ headers: undefined, apiKey: 'literal', apiKeyExpression: '${env:LRD_TEST_MCP_KEY}' }));
      } finally {
        delete process.env.LRD_TEST_MCP_KEY;
      }
      expect(StreamableHTTPClientTransport).toHaveBeenCalledWith(
        new URL('https://mcp.example.com/sse'),
        { requestInit: { headers: { Authorization: 'Bearer from-env' } } },
      );
    });

    it('http: a literal apiKey that looks like an expression is sent verbatim', async () => {
      await manager.connect(httpServer({ headers: undefined, apiKey: '${env:HOME}' }));
      expect(StreamableHTTPClientTransport).toHaveBeenCalledWith(
        new URL('https://mcp.example.com/sse'),
        { requestInit: { headers: { Authorization: 'Bearer ${env:HOME}' } } },
      );
    });

    it('http: an unresolvable apiKeyExpression → error status, no unauthenticated connect', async () => {
      delete process.env.LRD_TEST_MISSING_KEY;
      const callsBefore = vi.mocked(StreamableHTTPClientTransport).mock.calls.length;
      const status = await manager.connect(httpServer({ headers: undefined, apiKeyExpression: '${env:LRD_TEST_MISSING_KEY}' }));
      expect(status.status).toBe('error');
      expect(status.error).toMatch(/Failed to resolve API key expression: environment variable LRD_TEST_MISSING_KEY is not set/);
      expect(vi.mocked(StreamableHTTPClientTransport).mock.calls.length).toBe(callsBefore);
    });

    it('http: system trust passes no custom fetch', async () => {
      await manager.connect(httpServer({ tlsTrust: 'system' }));
      const options = (vi.mocked(StreamableHTTPClientTransport).mock.calls.slice(-1)[0]?.[1] as unknown as Record<string, unknown>);
      expect(options.fetch).toBeUndefined();
    });

    describe('pinned trust', () => {
      beforeEach(() => {
        mockTls.presented = undefined;
        mockTls.change = undefined;
        mockSetPinnedKey.mockClear();
      });

      it('passes the pinning fetch to the transport', async () => {
        await manager.connect(httpServer({ tlsTrust: 'pinned', pinnedKeySha256: 'a'.repeat(64) }));
        const options = (vi.mocked(StreamableHTTPClientTransport).mock.calls.slice(-1)[0]?.[1] as unknown as Record<string, unknown>);
        expect(options.fetch).toBe('pinning-fetch');
      });

      it('pins the first key only after the handshake succeeded', async () => {
        mockTls.presented = 'b'.repeat(64);
        const status = await manager.connect(httpServer({ id: 'p1', tlsTrust: 'pinned' }));
        expect(status.status).toBe('connected');
        expect(mockSetPinnedKey).toHaveBeenCalledWith('p1', 'b'.repeat(64));
      });

      it('does not pin when the first connect fails', async () => {
        mockTls.presented = 'b'.repeat(64);
        mockState.connectImpl = async () => {
          throw new Error('boom');
        };
        const status = await manager.connect(httpServer({ id: 'p2', tlsTrust: 'pinned' }));
        expect(status.status).toBe('error');
        expect(mockSetPinnedKey).not.toHaveBeenCalled();
      });

      it('does not re-pin when a pin already exists', async () => {
        mockTls.presented = 'a'.repeat(64);
        await manager.connect(httpServer({ id: 'p3', tlsTrust: 'pinned', pinnedKeySha256: 'a'.repeat(64) }));
        expect(mockSetPinnedKey).not.toHaveBeenCalled();
      });

      it('a changed key → error status carrying certChange', async () => {
        mockTls.change = { pinned: 'a'.repeat(64), presented: 'b'.repeat(64) };
        mockState.connectImpl = async () => {
          throw new TypeError('fetch failed');
        };
        const status = await manager.connect(httpServer({ id: 'p4', tlsTrust: 'pinned', pinnedKeySha256: 'a'.repeat(64) }));
        expect(status.status).toBe('error');
        expect(status.certChange).toEqual(mockTls.change);
        expect(status.error).toMatch(/certificate key changed/);
      });
    });

    it('an untrusted certificate error under system trust sets tlsUntrusted', async () => {
      mockState.connectImpl = async () => {
        throw Object.assign(new TypeError('fetch failed'), {
          cause: Object.assign(new Error('self signed'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
        });
      };
      const status = await manager.connect(httpServer({ id: 'u1' }));
      expect(status.tlsUntrusted).toBe(true);
      expect(status.error).toMatch(/not trusted/);
    });

    it('ENOENT → status error carries the friendly "Command not found" text', async () => {
      mockState.connectImpl = async () => {
        throw Object.assign(new Error('spawn nope ENOENT'), { code: 'ENOENT' });
      };
      const status = await manager.connect(stdioServer({ command: 'nope -c x.yaml' }));
      expect(status.status).toBe('error');
      expect(status.error).toMatch(/^Command not found: nope\./);
    });

    it('marks the entry as error on connect timeout', async () => {
      vi.useFakeTimers();
      mockState.connectImpl = () => new Promise(() => undefined); // hangs forever
      const promise = manager.connect(stdioServer());
      await vi.advanceTimersByTimeAsync(MCP_CONNECT_TIMEOUT);
      const status = await promise;
      expect(status.status).toBe('error');
      expect(status.error).toContain('timed out after');
      expect(lastClient().close).toHaveBeenCalled();
    });

    it('uses a per-server timeout override instead of the global default', async () => {
      vi.useFakeTimers();
      mockState.connectImpl = () => new Promise(() => undefined); // hangs forever
      const customTimeout = 3000;
      const promise = manager.connect(stdioServer({ timeout: customTimeout }));
      await vi.advanceTimersByTimeAsync(customTimeout);
      const status = await promise;
      expect(status.status).toBe('error');
      expect(status.error).toContain('timed out after');
    });

    it('marks the entry as error when connect throws', async () => {
      mockState.connectImpl = async () => {
        throw new Error('spawn failed');
      };
      const status = await manager.connect(stdioServer());
      expect(status.status).toBe('error');
      expect(status.error).toBe('spawn failed');
    });

    it('sets error status when the transport dies mid-session (onerror)', async () => {
      await manager.connect(stdioServer());
      lastClient().onerror?.(new Error('connection reset'));
      expect(manager.getStatuses()[0]).toMatchObject({ status: 'error', error: 'connection reset' });
    });

    it('reconnect with a changed config reuses the entry (edit → reconnect)', async () => {
      mockState.listToolsImpl = () =>
        Promise.resolve({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
      await manager.connect(stdioServer({ id: 'srv-1', name: 'A', command: 'node a.js' }));
      expect(manager.getStatuses()).toHaveLength(1);

      mockState.listToolsImpl = () =>
        Promise.resolve({ tools: [{ name: 'greet', inputSchema: { type: 'object' } }] });
      await manager.connect(stdioServer({ id: 'srv-1', name: 'A', command: 'node b.js' }));

      // Exactly one status entry, connected, with the NEW config's tools.
      expect(manager.getStatuses()).toHaveLength(1);
      expect(manager.getStatuses()[0]).toMatchObject({ serverId: 'srv-1', status: 'connected' });
      expect(manager.getStatuses()[0].tools?.map((t) => t.name)).toEqual(['greet']);
    });

    it('reconnect closes the previous client before swapping in the new one (no orphaned stdio child)', async () => {
      await manager.connect(stdioServer());
      const previous = lastClient();
      await manager.connect(stdioServer());
      const current = lastClient();
      expect(previous.close).toHaveBeenCalled();
      expect(current.close).not.toHaveBeenCalled();
      expect(manager.getStatuses()[0]).toMatchObject({ serverId: 'srv-1', status: 'connected' });
    });

    it('a failed reconnect closes the previous client and marks the entry error', async () => {
      await manager.connect(stdioServer());
      const previous = lastClient();
      mockState.connectImpl = async () => {
        throw new Error('spawn failed');
      };
      const status = await manager.connect(stdioServer());
      expect(status.status).toBe('error');
      expect(status.error).toBe('spawn failed');
      expect(previous.close).toHaveBeenCalled();
    });

    it('concurrent connects for one id: only the latest generation applies — the stale result is discarded and its client closed', async () => {
      const gates = gatedConnect();
      const stale = manager.connect(stdioServer());
      const latest = manager.connect(stdioServer());
      // Let both attempts reach `client.connect` (the stdio env build is
      // async), so both gates exist before we interleave the settlements.
      await vi.waitFor(() => expect(gates).toHaveLength(2));
      expect(mockInstances).toHaveLength(2);

      // The FIRST attempt settles — but the second connect has superseded
      // it, so its result must be discarded and its client closed.
      gates[0]();
      await stale;
      expect((mockInstances[0] as MockClientInstance).close).toHaveBeenCalled();
      // The entry must still be in the SECOND attempt's state — the stale
      // result did not clobber it.
      expect(manager.getStatuses()[0]).toMatchObject({ serverId: 'srv-1', status: 'connecting' });

      gates[1]();
      const status = await latest;
      const current = lastClient();
      expect(status.status).toBe('connected');
      expect(current.close).not.toHaveBeenCalled();
      // One entry, connected, owned by the latest attempt's client.
      expect(manager.getStatuses()).toHaveLength(1);
      expect(manager.getStatuses()[0]).toMatchObject({ serverId: 'srv-1', status: 'connected' });
    });

    it('disconnect during an in-flight connect: the stale result is discarded, its client closed, status stays disconnected', async () => {
      const gates = gatedConnect();
      const pending = manager.connect(stdioServer());
      // The attempt must be genuinely in flight (at `client.connect`) before
      // the disconnect invalidates it.
      await vi.waitFor(() => expect(gates).toHaveLength(1));
      await manager.disconnect('srv-1');
      expect(manager.getStatuses()[0]).toMatchObject({ serverId: 'srv-1', status: 'disconnected' });

      gates[0]();
      const status = await pending;
      // The in-flight connect settled AFTER the disconnect — it must not
      // have marked the entry connected, and its client is closed.
      expect(status.status).toBe('disconnected');
      expect(lastClient().close).toHaveBeenCalled();
      expect(manager.getStatuses()[0]).toEqual({ serverId: 'srv-1', status: 'disconnected' });
    });
  });

  describe('getLlmToolsBundle', () => {
    it('returns empty tools + map with no connected servers', () => {
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools).toEqual([]);
      expect(bundle.toolToServer.size).toBe(0);
    });

    it('omits disabled tools from the bundle and routing map', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ name: 'My Server', disabledTools: ['echo'] }));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools.map((t) => t.function.name)).toEqual(['my_server__greet']);
      expect(bundle.toolToServer.has('my_server__echo')).toBe(false);
    });

    it('qualifies tool names as sanitizedServerName__toolName', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ name: 'My Server' }));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools.map((t) => t.function.name)).toEqual(['my_server__echo', 'my_server__greet']);
      expect(bundle.tools[0]).toEqual({
        type: 'function',
        function: {
          name: 'my_server__echo',
          description: 'echoes input',
          parameters: { type: 'object', properties: {} },
        },
      });
      expect(bundle.toolToServer.get('my_server__echo')).toEqual({
        serverId: 'srv-1',
        originalName: 'echo',
        name: 'My Server',
      });
    });

    it('produces unique qualified names when two servers expose the same tool', async () => {
      mockState.listToolsImpl = () =>
        Promise.resolve({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha' }));
      await manager.connect(stdioServer({ id: 'b', name: 'Beta' }));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools.map((t) => t.function.name)).toEqual(['alpha__echo', 'beta__echo']);
      expect(bundle.toolToServer.get('beta__echo')?.originalName).toBe('echo');
    });

    it('disambiguates two server names that collide after sanitization (order-independent)', async () => {
      mockState.listToolsImpl = () =>
        Promise.resolve({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
      // "My Server" and "my_server" both sanitize to "my_server".
      await manager.connect(stdioServer({ id: 'a', name: 'My Server' }));
      await manager.connect(stdioServer({ id: 'b', name: 'my_server' }));
      const bundle = manager.getLlmToolsBundle();

      const names = bundle.tools.map((t) => t.function.name);
      expect(names).toHaveLength(2);
      expect(new Set(names).size).toBe(2); // distinct, not colliding

      // Every member of the colliding group is suffixed (not just the
      // second one), so the qualifier does not depend on connect order.
      expect(names.every((n) => n !== 'my_server__echo')).toBe(true);

      const nameForServer = (serverId: string): string | undefined =>
        [...bundle.toolToServer.entries()].find(([, route]) => route.serverId === serverId)?.[0];
      const qualifiedA = nameForServer('a');
      const qualifiedB = nameForServer('b');
      expect(qualifiedA).toBeDefined();
      expect(qualifiedB).toBeDefined();
      expect(qualifiedA).not.toBe(qualifiedB);

      // Each qualified name resolves back to the correct server's tool.
      expect(manager.resolveQualifiedName('a', 'echo')).toBe(qualifiedA);
      expect(manager.resolveQualifiedName('b', 'echo')).toBe(qualifiedB);
    });

    it('a non-colliding server keeps the plain sanitized qualifier (no visible change)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ name: 'Solo Server' }));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools.map((t) => t.function.name)).toEqual(['solo_server__echo', 'solo_server__greet']);
    });

    it('excludes disabled servers', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha', enabled: false }));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools).toEqual([]);
    });

    it('excludes servers in error status', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha' }));
      lastClient().onerror?.(new Error('crash'));
      const bundle = manager.getLlmToolsBundle();
      expect(bundle.tools).toEqual([]);
    });
  });

  describe('getToolCallLimits', () => {
    it('excludes a server whose every tool is disabled (same set rule as getLlmToolsBundle)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ disabledTools: ['echo', 'greet'] }));
      expect(manager.getToolCallLimits()).toEqual(new Map());
    });

    it('connected + enabled server with maxToolCalls: 0 → 0 in the map (falsy value, not the default)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ maxToolCalls: 0 }));
      expect(manager.getToolCallLimits()).toEqual(new Map([['srv-1', 0]]));
    });

    it('connected + enabled server with the field absent → 8 in the map (default)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      expect(manager.getToolCallLimits()).toEqual(new Map([['srv-1', 8]]));
    });

    it('connected + enabled server with maxToolCalls: 10000 → 10000 in the map (no upper bound)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ maxToolCalls: 10000 }));
      expect(manager.getToolCallLimits()).toEqual(new Map([['srv-1', 10000]]));
    });

    it('excludes disconnected and disabled servers (same set rule as getLlmToolsBundle)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha' }));
      await manager.connect(stdioServer({ id: 'b', name: 'Beta', enabled: false }));
      await manager.disconnect('a');
      expect(manager.getToolCallLimits()).toEqual(new Map());
    });

    it('excludes a connected + enabled server with zero tools, even with maxToolCalls: 0', async () => {
      // The default listTools mock returns no tools — the zero-tools set rule
      // must keep such a server out of the budget (its 0 could never lift the
      // cap anyway, and its calls would be unroutable).
      await manager.connect(stdioServer({ maxToolCalls: 0 }));
      expect(manager.getToolCallLimits()).toEqual(new Map());
    });
  });

  describe('callTool', () => {
    it('routes to the owning server by qualified name', async () => {
      mockState.listToolsImpl = () =>
        Promise.resolve({ tools: [{ name: 'echo', inputSchema: { type: 'object' } }] });
      const beforeA = mockInstances.length;
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha' }));
      const clientA = mockInstances[beforeA] as MockClientInstance;
      await manager.connect(stdioServer({ id: 'b', name: 'Beta' }));
      const clientB = lastClient();
      clientA.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'from-alpha' }] });
      clientB.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'from-beta' }] });

      const result = await manager.callTool('alpha__echo', { msg: 'hi' });
      expect(result).toBe('from-alpha');
      // No signal passed → the SDK options are `undefined` (timeout-only).
      expect(clientA.callTool).toHaveBeenCalledWith({ name: 'echo', arguments: { msg: 'hi' } }, undefined, undefined);
      expect(clientB.callTool).not.toHaveBeenCalled();
    });

    it('throws for an unknown qualified tool name', async () => {
      await expect(manager.callTool('nobody__tool', {})).rejects.toThrow('Unknown MCP tool: nobody__tool');
    });

    it('throws when the owning server is no longer connected', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      await manager.disconnect('srv-1');
      await expect(manager.callTool('my_server__echo', {})).rejects.toThrow('Unknown MCP tool');
    });

    it('rejects with a timeout error when the tool call hangs', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      vi.useFakeTimers();
      mockState.callToolImpl = () => new Promise(() => undefined); // hangs forever
      const promise = manager.callTool('my_server__echo', { a: 1 });
      // Attach the reaction BEFORE advancing — an unhandled rejection
      // during the fake-timer flush would leak as an unhandled error.
      const assertion = expect(promise).rejects.toThrow('timed out after');
      await vi.advanceTimersByTimeAsync(MCP_TOOL_CALL_TIMEOUT);
      await assertion;
    });

    it('an abort cancels the SDK request via the signal and settles as the aborted marker (no throw)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      vi.useFakeTimers();
      const controller = new AbortController();
      // Fake the real SDK: the request stays pending until the signal
      // aborts it, then rejects. The manager must settle on THAT — not on
      // its own timeout timer (no timer is advanced in this test).
      mockState.callToolImpl = (_params, options) =>
        new Promise<unknown>((_resolve, reject) => {
          const signal = options?.signal;
          if (signal?.aborted) {
            reject(new Error('aborted'));
            return;
          }
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });

      const promise = manager.callTool('my_server__echo', { a: 1 }, controller.signal);
      const assertion = expect(promise).resolves.toBe(MCP_TOOL_CALL_ABORTED);

      // The signal reached the SDK request options — the underlying request
      // is what gets cancelled, not just a local timer racing it.
      expect(lastClient().callTool).toHaveBeenCalledWith(
        { name: 'echo', arguments: { a: 1 } },
        undefined,
        { signal: controller.signal },
      );

      controller.abort();
      await assertion;
    });

    it('an already-aborted signal settles immediately as the aborted marker (no SDK round trip)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      const controller = new AbortController();
      controller.abort();
      const result = await manager.callTool('my_server__echo', { a: 1 }, controller.signal);
      expect(result).toBe(MCP_TOOL_CALL_ABORTED);
      expect(lastClient().callTool).not.toHaveBeenCalled();
    });

    it('prefixes error results with [Tool error]', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      mockState.callToolImpl = () =>
        Promise.resolve({ content: [{ type: 'text', text: 'bad' }], isError: true });
      const result = await manager.callTool('my_server__echo', {});
      expect(result).toBe('[Tool error] bad');
    });

    it('serializes legacy toolResult shapes without a content array', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer());
      mockState.callToolImpl = () => Promise.resolve({ toolResult: { answer: 42 } });
      const result = await manager.callTool('my_server__echo', {});
      expect(result).toBe('{"answer":42}');
    });
  });

  describe('disconnect / disconnectAll', () => {
    it('disconnect closes the client and resets status', async () => {
      await manager.connect(stdioServer());
      const client = lastClient();
      await manager.disconnect('srv-1');
      expect(client.close).toHaveBeenCalled();
      expect(manager.getStatuses()[0]).toEqual({ serverId: 'srv-1', status: 'disconnected' });
    });

    it('disconnect is a no-op for unknown ids', async () => {
      await expect(manager.disconnect('ghost')).resolves.toBeUndefined();
    });

    it('disconnectAll closes every client', async () => {
      await manager.connect(stdioServer({ id: 'a' }));
      await manager.connect(stdioServer({ id: 'b' }));
      await manager.disconnectAll();
      for (const instance of mockInstances) {
        expect((instance as MockClientInstance).close).toHaveBeenCalled();
      }
      expect(manager.getStatuses().every((s) => s.status === 'disconnected')).toBe(true);
    });
  });

  describe('remove', () => {
    it('closes the client and drops the entry (no stale status or summary)', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ id: 'srv-1', name: 'Echo' }));
      expect(manager.getStatuses()).toHaveLength(1);
      expect(manager.getServerSummaries()).toHaveLength(1);

      await manager.remove('srv-1');

      expect(lastClient().close).toHaveBeenCalled();
      expect(manager.getStatuses()).toEqual([]);
      expect(manager.getServerSummaries()).toEqual([]);
    });

    it('remove during an in-flight connect: the entry is gone and the stale connect is discarded', async () => {
      const gates = gatedConnect();
      const pending = manager.connect(stdioServer());
      // The attempt must be genuinely in flight (at `client.connect`) before
      // the remove invalidates it.
      await vi.waitFor(() => expect(gates).toHaveLength(1));
      await manager.remove('srv-1');
      expect(manager.getStatuses()).toEqual([]);
      expect(manager.getServerSummaries()).toEqual([]);

      gates[0]();
      const status = await pending;
      expect(status.status).toBe('disconnected');
      expect(lastClient().close).toHaveBeenCalled();
      // The stale connect must not have re-created or re-populated the entry.
      expect(manager.getStatuses()).toEqual([]);
    });

    it('is a no-op for unknown ids', async () => {
      await expect(manager.remove('ghost')).resolves.toBeUndefined();
      expect(manager.getStatuses()).toEqual([]);
    });
  });

  describe('statuses', () => {
    it('getStatuses returns one entry per known server', async () => {
      await manager.connect(stdioServer({ id: 'a' }));
      await manager.connect(stdioServer({ id: 'b' }));
      expect(manager.getStatuses().map((s) => s.serverId).sort()).toEqual(['a', 'b']);
    });

    it('getConnectedServerNames returns display names of connected, enabled servers', async () => {
      mockState.listToolsImpl = twoToolList;
      await manager.connect(stdioServer({ id: 'a', name: 'Alpha' }));
      await manager.connect(stdioServer({ id: 'b', name: 'Beta', enabled: false }));
      expect(manager.getConnectedServerNames()).toEqual(['Alpha']);
    });
  });
});

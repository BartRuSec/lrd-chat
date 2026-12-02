import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer, NewMcpServerInput } from '../types.js';

/**
 * In-memory stand-in for the settings store's `mcpServers` field — the mock
 * mirrors the real `settings.data.ts` accessors (read returns the live array
 * reference, write replaces it), so read→mutate→write cycles behave exactly
 * as they do against electron-store.
 */
const mockSettingsData = {
  readStoredMcpServers: vi.fn(),
  writeStoredMcpServers: vi.fn(),
};

vi.mock('../settings/settings.data.js', () => mockSettingsData);

const mcpData = await import('./mcp.data.js');

const stored: McpServer[] = [];

beforeEach(() => {
  stored.length = 0;
  vi.clearAllMocks();
  mockSettingsData.readStoredMcpServers.mockImplementation(() => stored);
  mockSettingsData.writeStoredMcpServers.mockImplementation((servers: McpServer[]) => {
    stored.length = 0;
    stored.push(...servers);
  });
});

const stdioInput = (over: Partial<NewMcpServerInput> = {}): NewMcpServerInput => ({
  name: 'Echo',
  type: 'stdio',
  command: 'node echo-server.mjs',
  enabled: true,
  ...over,
});

describe('mcp.data CRUD (settings store `mcpServers` field)', () => {
  it('addMcpServer appends a record and returns the server with id + timestamps', () => {
    const before = Date.now();
    const server = mcpData.addMcpServer(stdioInput());
    const after = Date.now();
    expect(server.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(server.createdAt).toBeGreaterThanOrEqual(before);
    expect(server.createdAt).toBeLessThanOrEqual(after);
    expect(server.updatedAt).toBe(server.createdAt);
    expect(mcpData.getMcpServer(server.id)).toEqual(server);
  });

  it('addMcpServer persists the WHOLE record in the field (single atomic write)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: 0 }));
    expect(mockSettingsData.writeStoredMcpServers).toHaveBeenCalledTimes(1);
    expect(mockSettingsData.writeStoredMcpServers).toHaveBeenCalledWith([server]);
    expect(stored).toEqual([server]);
  });

  it('addMcpServer with maxToolCalls: 0 round-trips as 0 (falsy value must not collapse to the default)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: 0 }));
    expect(server.maxToolCalls).toBe(0);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(0);
  });

  it('addMcpServer with maxToolCalls: 10000 round-trips as 10000 (no upper bound)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: 10000 }));
    expect(server.maxToolCalls).toBe(10000);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(10000);
  });

  it('addMcpServer with an invalid maxToolCalls stores and loads 8 (default)', () => {
    const server = mcpData.addMcpServer(stdioInput({ maxToolCalls: Number.NaN }));
    expect(server.maxToolCalls).toBe(8);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(8);
  });

  it('addMcpServer with the field absent stores and loads 8 (default)', () => {
    const server = mcpData.addMcpServer(stdioInput());
    expect(server.maxToolCalls).toBe(8);
    expect(mcpData.getMcpServer(server.id)?.maxToolCalls).toBe(8);
  });

  it('allowAttachments: false is preserved; absent reads back as true', () => {
    const off = mcpData.addMcpServer(stdioInput({ allowAttachments: false }));
    expect(mcpData.getMcpServer(off.id)?.allowAttachments).toBe(false);
    const on = mcpData.addMcpServer(stdioInput());
    expect(mcpData.getMcpServer(on.id)?.allowAttachments).toBe(true);
  });

  it('updateMcpServer changes maxToolCalls 8 → 0 → 42 across two updates', () => {
    const created = mcpData.addMcpServer(stdioInput());
    expect(created.maxToolCalls).toBe(8);
    const toZero = mcpData.updateMcpServer(created.id, stdioInput({ maxToolCalls: 0 }));
    expect(toZero?.maxToolCalls).toBe(0);
    const to42 = mcpData.updateMcpServer(created.id, stdioInput({ maxToolCalls: 42 }));
    expect(to42?.maxToolCalls).toBe(42);
    expect(mcpData.getMcpServer(created.id)?.maxToolCalls).toBe(42);
  });

  it('stdio: args round-trip through the field', () => {
    const server = mcpData.addMcpServer(stdioInput({ args: ['a.js', '--flag'] }));
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.args).toEqual(['a.js', '--flag']);
    expect(loaded?.command).toBe('node echo-server.mjs');
  });

  it('http: headers round-trip through the field', () => {
    const input: NewMcpServerInput = {
      name: 'Web',
      type: 'http',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer tok' },
      enabled: false,
    };
    const server = mcpData.addMcpServer(input);
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.url).toBe('https://mcp.example.com/sse');
    expect(loaded?.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(loaded?.enabled).toBe(false);
  });

  it('stdio env round-trips through the field', () => {
    const server = mcpData.addMcpServer(stdioInput({ env: { FOO: 'bar' } }));
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.env).toEqual({ FOO: 'bar' });
  });

  it('http apiKey round-trips through the field', () => {
    const server = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.apiKey).toBe('sk-1');
  });

  it('addMcpServer without env/apiKey loads both as undefined (legacy shape)', () => {
    const server = mcpData.addMcpServer(stdioInput());
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.env).toBeUndefined();
    expect(loaded?.apiKey).toBeUndefined();
  });

  it('updateMcpServer sets env on an existing stdio record', () => {
    const created = mcpData.addMcpServer(stdioInput());
    const updated = mcpData.updateMcpServer(created.id, stdioInput({ env: { A: '1' } }));
    expect(updated?.env).toEqual({ A: '1' });
    const loaded = mcpData.getMcpServer(created.id);
    expect(loaded?.env).toEqual({ A: '1' });
  });

  it('updateMcpServer sets apiKey on an existing http record', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', enabled: true });
    const updated = mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-2', enabled: true });
    expect(updated?.apiKey).toBe('sk-2');
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBe('sk-2');
  });

  it('updateMcpServer clears env when passed undefined', () => {
    const created = mcpData.addMcpServer(stdioInput({ env: { A: '1' } }));
    mcpData.updateMcpServer(created.id, stdioInput());
    expect(mcpData.getMcpServer(created.id)?.env).toBeUndefined();
  });

  it('updateMcpServer clears apiKey when input apiKey is undefined (full replace)', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', enabled: true });
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBeUndefined();
  });

  it('updateMcpServer clears apiKey when passed empty string', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', apiKey: '', enabled: true });
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBeUndefined();
  });

  it('updateMcpServer replaces apiKey when passed a non-empty string', () => {
    const created = mcpData.addMcpServer({ name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-1', enabled: true });
    mcpData.updateMcpServer(created.id, { name: 'Web', type: 'http', url: 'https://x', apiKey: 'sk-2', enabled: true });
    expect(mcpData.getMcpServer(created.id)?.apiKey).toBe('sk-2');
  });

  it('omitted args/headers load as undefined', () => {
    const server = mcpData.addMcpServer(stdioInput());
    const loaded = mcpData.getMcpServer(server.id);
    expect(loaded?.args).toBeUndefined();
    expect(loaded?.headers).toBeUndefined();
  });

  it('getAllMcpServers returns all records in insertion order', () => {
    const a = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    const b = mcpData.addMcpServer(stdioInput({ name: 'B' }));
    const c = mcpData.addMcpServer(stdioInput({ name: 'C' }));
    expect(mcpData.getAllMcpServers().map((s) => s.name)).toEqual(['A', 'B', 'C']);
    expect(mcpData.getAllMcpServers().map((s) => s.id)).toEqual([a.id, b.id, c.id]);
  });

  it('getAllMcpServers returns [] when the field is empty', () => {
    expect(mcpData.getAllMcpServers()).toEqual([]);
  });

  it('getMcpServer returns null for unknown ids', () => {
    expect(mcpData.getMcpServer('ghost')).toBeNull();
  });

  it('deleteMcpServer removes the record', () => {
    const server = mcpData.addMcpServer(stdioInput());
    mcpData.deleteMcpServer(server.id);
    expect(mcpData.getMcpServer(server.id)).toBeNull();
    expect(mcpData.getAllMcpServers()).toHaveLength(0);
  });

  it('setMcpServerEnabled toggles the record', () => {
    const server = mcpData.addMcpServer(stdioInput());
    mcpData.setMcpServerEnabled(server.id, false);
    expect(mcpData.getMcpServer(server.id)?.enabled).toBe(false);
    mcpData.setMcpServerEnabled(server.id, true);
    expect(mcpData.getMcpServer(server.id)?.enabled).toBe(true);
  });

  it('setMcpServerEnabled on an unknown id is a no-op (no write, no throw)', () => {
    const before = mockSettingsData.writeStoredMcpServers.mock.calls.length;
    mcpData.setMcpServerEnabled('ghost', false);
    expect(mockSettingsData.writeStoredMcpServers.mock.calls.length).toBe(before);
  });

  it('timeout round-trips through the field; absent stays undefined', () => {
    const withTimeout = mcpData.addMcpServer(stdioInput({ timeout: 5000 }));
    expect(mcpData.getMcpServer(withTimeout.id)?.timeout).toBe(5000);

    const withoutTimeout = mcpData.addMcpServer(stdioInput());
    expect(mcpData.getMcpServer(withoutTimeout.id)?.timeout).toBeUndefined();
  });

  it('updateMcpServer changes the timeout, including clearing it back to undefined', () => {
    const created = mcpData.addMcpServer(stdioInput({ timeout: 5000 }));
    const updated = mcpData.updateMcpServer(created.id, stdioInput({ timeout: 9000 }));
    expect(updated?.timeout).toBe(9000);
    const cleared = mcpData.updateMcpServer(created.id, stdioInput());
    expect(cleared?.timeout).toBeUndefined();
  });

  it('updateMcpServer updates all fields, bumps updatedAt, preserves createdAt', () => {
    const created = mcpData.addMcpServer(stdioInput({ args: ['a.js'] }));
    const createdAt = created.createdAt;
    const clock = Date.now() + 5000;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(clock);
    try {
      const updated = mcpData.updateMcpServer(created.id, {
        name: 'Renamed',
        type: 'stdio',
        command: 'node new.js',
        args: ['b.js', '--x'],
        url: undefined,
        enabled: false,
      });
      expect(updated).not.toBeNull();
      expect(updated?.name).toBe('Renamed');
      expect(updated?.command).toBe('node new.js');
      expect(updated?.args).toEqual(['b.js', '--x']);
      expect(updated?.enabled).toBe(false);
      expect(updated?.createdAt).toBe(createdAt);
      expect(updated?.updatedAt).toBe(clock);
      // Re-read from the field round-trips the fields identically.
      expect(mcpData.getMcpServer(created.id)).toEqual(updated);
    } finally {
      spy.mockRestore();
    }
  });

  it('updateMcpServer type switch stdio→http nulls command/args and sets url', () => {
    const created = mcpData.addMcpServer(stdioInput({ command: 'node x.js', args: ['a'] }));
    const updated = mcpData.updateMcpServer(created.id, {
      name: created.name,
      type: 'http',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer tok' },
      enabled: true,
    });
    expect(updated?.type).toBe('http');
    expect(updated?.command).toBeUndefined();
    expect(updated?.args).toBeUndefined();
    expect(updated?.url).toBe('https://mcp.example.com/sse');
    expect(updated?.headers).toEqual({ Authorization: 'Bearer tok' });
  });

  it('updateMcpServer returns null for unknown ids without touching existing records', () => {
    const created = mcpData.addMcpServer(stdioInput());
    expect(mcpData.updateMcpServer('ghost', stdioInput({ name: 'Nope' }))).toBeNull();
    expect(mcpData.getMcpServer(created.id)).toEqual(created);
    expect(mcpData.getAllMcpServers()).toHaveLength(1);
  });

  it('getAllMcpServers reflects an update', () => {
    const created = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    mcpData.updateMcpServer(created.id, { ...stdioInput(), name: 'A2' });
    expect(mcpData.getAllMcpServers().map((srv) => srv.name)).toEqual(['A2']);
  });
});

describe('mcp.data TLS pin handling', () => {
  const pin = 'a'.repeat(64);
  const httpInput = (over: Partial<NewMcpServerInput> = {}): NewMcpServerInput => ({
    name: 'Obsidian',
    type: 'http',
    url: 'https://127.0.0.1:27124/mcp',
    enabled: true,
    tlsTrust: 'pinned',
    pinnedKeySha256: pin,
    ...over,
  });

  it('keeps the pin on an update that stays pinned on the same origin', () => {
    const added = mcpData.addMcpServer(httpInput());
    const updated = mcpData.updateMcpServer(added.id, httpInput({ url: 'https://127.0.0.1:27124/other' }));
    expect(updated?.pinnedKeySha256).toBe(pin);
  });

  it('drops the pin when the URL origin changes', () => {
    const added = mcpData.addMcpServer(httpInput());
    const updated = mcpData.updateMcpServer(added.id, httpInput({ url: 'https://example.com/mcp' }));
    expect(updated?.pinnedKeySha256).toBeUndefined();
  });

  it('drops the pin when trust goes back to system', () => {
    const added = mcpData.addMcpServer(httpInput());
    const updated = mcpData.updateMcpServer(added.id, httpInput({ tlsTrust: 'system' }));
    expect(updated?.pinnedKeySha256).toBeUndefined();
  });

  it('setPinnedKey touches only that field', () => {
    const added = mcpData.addMcpServer(httpInput({ pinnedKeySha256: undefined }));
    mcpData.setPinnedKey(added.id, pin);
    expect(mcpData.getMcpServer(added.id)).toEqual({ ...added, pinnedKeySha256: pin });
  });

  it('setTlsPinned switches to pinned and clears any pin', () => {
    const added = mcpData.addMcpServer(httpInput({ tlsTrust: 'system', pinnedKeySha256: undefined }));
    mcpData.setTlsPinned(added.id);
    const after = mcpData.getMcpServer(added.id);
    expect(after?.tlsTrust).toBe('pinned');
    expect(after?.pinnedKeySha256).toBeUndefined();
  });
});

describe('mcp.data disabledTools', () => {
  const input = (over: Partial<NewMcpServerInput> = {}): NewMcpServerInput => ({
    name: 'S',
    type: 'stdio',
    command: 'node s.js',
    enabled: true,
    ...over,
  });

  it('stores a de-duplicated list of disabled tools', () => {
    const added = mcpData.addMcpServer(input({ disabledTools: ['a', 'b', 'a'] }));
    expect(added.disabledTools).toEqual(['a', 'b']);
  });

  it('omits the field when the list is empty or absent (all tools enabled)', () => {
    expect(mcpData.addMcpServer(input({ disabledTools: [] })).disabledTools).toBeUndefined();
    expect(mcpData.addMcpServer(input()).disabledTools).toBeUndefined();
  });

  it('clears the list on update when everything is re-enabled', () => {
    const added = mcpData.addMcpServer(input({ disabledTools: ['a'] }));
    expect(mcpData.updateMcpServer(added.id, input({ disabledTools: [] }))?.disabledTools).toBeUndefined();
  });
});

describe('reorderMcpServers', () => {
  it('rewrites the stored array in the given order', () => {
    const a = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    const b = mcpData.addMcpServer(stdioInput({ name: 'B' }));
    const c = mcpData.addMcpServer(stdioInput({ name: 'C' }));
    mcpData.reorderMcpServers([c.id, a.id, b.id]);
    expect(mcpData.getAllMcpServers().map((s) => s.name)).toEqual(['C', 'A', 'B']);
  });

  it('rejects unknown, missing or duplicate ids without writing', () => {
    const a = mcpData.addMcpServer(stdioInput({ name: 'A' }));
    const b = mcpData.addMcpServer(stdioInput({ name: 'B' }));
    mockSettingsData.writeStoredMcpServers.mockClear();
    expect(() => mcpData.reorderMcpServers([a.id])).toThrow();
    expect(() => mcpData.reorderMcpServers([a.id, 'nope'])).toThrow();
    expect(() => mcpData.reorderMcpServers([a.id, a.id])).toThrow();
    expect(mockSettingsData.writeStoredMcpServers).not.toHaveBeenCalled();
    expect(mcpData.getAllMcpServers().map((s) => s.id)).toEqual([a.id, b.id]);
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockIpcMain = {
  on: vi.fn(),
  handle: vi.fn(),
};

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
}));

vi.stubGlobal('fetch', vi.fn());

const { registerAIEndpointProbeHandlers } = await import('./aiEndpointProbes.js');

/**
 * `ai:getModels` / `ai:testConnection` — plain HTTP, no `ai` SDK involved.
 * There is no provider-agnostic "list models" capability in the SDK (a
 * provider only ever constructs a model from an id you already know), so
 * these two stay exactly as they were before the migration.
 */
describe('AI endpoint probes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerAIEndpointProbeHandlers();
  });

  const getHandler = (channel: string) => mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === channel)?.[1];

  describe('ai:getModels', () => {
    it('returns models for a valid /models body', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [
              { id: 'm1', name: 'gpt-4', owned_by: 'openai' },
              { id: 'm2', name: 'claude-3', owned_by: 'anthropic' },
            ],
          }),
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await getHandler('ai:getModels')(null, 'http://localhost:8000/v1');

      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'm1', name: 'gpt-4', ownedBy: 'openai' }),
          expect.objectContaining({ id: 'm2', name: 'claude-3', ownedBy: 'anthropic' }),
        ])
      );
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:8000/v1/models',
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      );
    });

    it('includes Authorization header when apiKey provided (openai)', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [{ id: 'm1', name: 'gpt-4', owned_by: 'openai' }] }) })
      );
      vi.stubGlobal('fetch', fetchMock);

      await getHandler('ai:getModels')(null, 'http://localhost:8000/v1', 'secret-key');

      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:8000/v1/models',
        expect.objectContaining({ headers: { Authorization: 'Bearer secret-key' } }),
      );
    });

    it('uses x-api-key + anthropic-version for apiType anthropic', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [{ id: 'claude-3', name: 'Claude 3', owned_by: 'anthropic' }] }) }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const result = await getHandler('ai:getModels')(null, 'http://localhost:8000/v1', 'sk-ant-key', 'anthropic');
      expect(result).toEqual([expect.objectContaining({ id: 'claude-3', name: 'Claude 3', ownedBy: 'anthropic' })]);
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:8000/v1/models',
        expect.objectContaining({ headers: expect.objectContaining({ 'x-api-key': 'sk-ant-key', 'anthropic-version': '2023-06-01' }) }),
      );
    });

    it('dedupes duplicate ids in the /models body, keeping the first occurrence', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            data: [
              { id: 'qwen', name: 'qwen3.6-35b', owned_by: 'dock-a' },
              { id: 'qwen', name: 'qwen3.6-35b', owned_by: 'dock-b' },
              { id: 'm2', name: 'claude-3', owned_by: 'anthropic' },
            ],
          }),
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await getHandler('ai:getModels')(null, 'http://localhost:8000/v1');

      expect(result).toEqual([
        expect.objectContaining({ id: 'qwen', ownedBy: 'dock-a' }),
        expect.objectContaining({ id: 'm2', ownedBy: 'anthropic' }),
      ]);
    });
  });

  describe('ai:testConnection', () => {
    const getTestConnectionHandler = () => getHandler('ai:testConnection');

    it('returns ok + compatible + models for a valid /models body', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ data: [{ id: 'm1', name: 'gpt-4', owned_by: 'openai' }] }) });
      vi.stubGlobal('fetch', fetchMock);
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result.ok).toBe(true);
      expect(result.compatible).toBe(true);
      expect(result.models).toEqual([expect.objectContaining({ id: 'm1', name: 'gpt-4', ownedBy: 'openai' })]);
    });

    it('returns unreachable on fetch rejection', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))));
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result).toEqual({ ok: false, compatible: false, errorKind: 'unreachable' });
    });

    it('returns auth-required on HTTP 401', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized' })));
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result.errorKind).toBe('auth-required');
    });

    it('returns not-compatible on HTTP 404', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 404, statusText: 'Not Found' })));
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result.errorKind).toBe('not-compatible');
    });

    it('returns not-compatible when body lacks data[].id', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ value: 'nope' }) })));
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result.errorKind).toBe('not-compatible');
    });

    it('returns invalid-url without calling fetch', async () => {
      const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
      vi.stubGlobal('fetch', fetchMock);
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'not a url' });
      expect(result.errorKind).toBe('invalid-url');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('uses x-api-key for apiType anthropic and still categorizes 401 as auth-required', async () => {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ data: [{ id: 'claude-3', name: 'Claude 3', owned_by: 'anthropic' }] }) });
      vi.stubGlobal('fetch', fetchMock);
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1', apiKey: 'sk-ant-key', apiType: 'anthropic' });
      expect(result.ok).toBe(true);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
      expect(url).toBe('http://localhost:8000/v1/models');
      expect(init.headers['x-api-key']).toBe('sk-ant-key');

      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized' })));
      const result401 = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1', apiType: 'anthropic' });
      expect(result401.errorKind).toBe('auth-required');
    });

    it('dedupes duplicate ids in the /models body, keeping the first occurrence', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          data: [
            { id: 'qwen', name: 'qwen3.6-35b', owned_by: 'dock-a' },
            { id: 'qwen', name: 'qwen3.6-35b', owned_by: 'dock-b' },
          ],
        }),
      });
      vi.stubGlobal('fetch', fetchMock);
      const result = await getTestConnectionHandler()(null, { apiEndpoint: 'http://localhost:8000/v1' });
      expect(result.models).toEqual([expect.objectContaining({ id: 'qwen', ownedBy: 'dock-a' })]);
    });
  });
});

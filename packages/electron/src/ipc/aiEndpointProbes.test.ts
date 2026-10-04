import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockIpcMain = {
  on: vi.fn(),
  handle: vi.fn(),
};

const mockGetModels = vi.fn();
const mockTestConnection = vi.fn();

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
}));

// The actual HTTP probe BEHAVIOR is unit-tested directly against
// `ai/ai.aiEndpointProbes.ts` — this file only verifies the IPC layer
// delegates to it, so `ai/ai.js` is mocked as a black box here.
vi.mock('../ai/ai.js', () => ({
  getModels: mockGetModels,
  testConnection: mockTestConnection,
}));

const { registerAIEndpointProbeHandlers } = await import('./aiEndpointProbes.js');

describe('AI endpoint probe IPC handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerAIEndpointProbeHandlers();
  });

  const getHandler = (channel: string) => mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === channel)?.[1];

  it('ai:getModels delegates to ai.getModels', async () => {
    mockGetModels.mockResolvedValue([{ id: 'm1', name: 'gpt-4', ownedBy: 'openai' }]);

    const result = await getHandler('ai:getModels')(null, 'http://localhost:8000/v1', 'secret-key', 'openai');

    expect(mockGetModels).toHaveBeenCalledWith('http://localhost:8000/v1', 'secret-key', 'openai');
    expect(result).toEqual([{ id: 'm1', name: 'gpt-4', ownedBy: 'openai' }]);
  });

  it('ai:testConnection delegates to ai.testConnection', async () => {
    mockTestConnection.mockResolvedValue({ ok: true, compatible: true, models: [] });
    const params = { apiEndpoint: 'http://localhost:8000/v1', apiKey: 'sk-ant-key', apiType: 'anthropic' as const };

    const result = await getHandler('ai:testConnection')(null, params);

    expect(mockTestConnection).toHaveBeenCalledWith(params);
    expect(result).toEqual({ ok: true, compatible: true, models: [] });
  });
});

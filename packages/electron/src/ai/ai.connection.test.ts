import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Model } from '../types.js';
import type { AppSettings } from '../settings/settings.types.js';

// The main process's OWNED connection state — moved from the renderer's
// connectionStore. The probe module and settings store are mocked (no fetch,
// no keychain); the broadcast is spied through the notify/ leaf.
const mockGetModels = vi.fn();
const mockUpdateSettings = vi.fn();
const mockNotifyChanged = vi.fn();

const mockSettings = {
  apiEndpoint: 'http://localhost:8000/v1',
  apiKey: undefined as string | undefined,
  apiType: 'openai' as 'openai' | 'anthropic',
  selectedModel: '',
} as AppSettings;

vi.mock('./ai.probes.js', () => ({
  getModels: () => mockGetModels(),
  testConnection: vi.fn(),
}));

vi.mock('../settings/settings.js', () => ({
  getSettings: () => mockSettings,
  // Mirror the real store: the write merges into the same object — but
  // through the spy, so the auto-select write is observable.
  updateSettings: (partial: Partial<AppSettings>): AppSettings => {
    const result = mockUpdateSettings(partial);
    Object.assign(mockSettings, partial);
    return (result as AppSettings) ?? mockSettings;
  },
}));

vi.mock('../notify/notify.js', () => ({
  notifier: { notifyChanged: (domain: string) => mockNotifyChanged(domain) },
}));

const { refreshConnectionState, getConnectionState, checkConnection } = await import('./ai.connection.js');

const models: Model[] = [
  { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
  { id: 'm2', name: 'claude-3', ownedBy: 'anthropic' },
];

describe('ai.connection (main-process-owned connection state)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSettings.apiEndpoint = 'http://localhost:8000/v1';
    mockSettings.apiKey = undefined;
    mockSettings.apiType = 'openai';
    mockSettings.selectedModel = '';
  });

  describe('refreshConnectionState', () => {
    it('invalid endpoint → disconnected, no probe', async () => {
      mockSettings.apiEndpoint = 'not-a-valid-url';

      await refreshConnectionState();

      expect(mockGetModels).not.toHaveBeenCalled();
      expect(getConnectionState()).toEqual({ status: 'disconnected', models: [] });
      expect(mockNotifyChanged).toHaveBeenCalledWith('models');
    });

    it('probe success → connected with the fetched models', async () => {
      mockGetModels.mockResolvedValue(models);

      await refreshConnectionState();

      expect(getConnectionState()).toEqual({ status: 'connected', models });
      expect(mockNotifyChanged).toHaveBeenCalledWith('models');
    });

    it('keeps the previous models visible during the probe (spinner over the old list)', async () => {
      mockGetModels.mockResolvedValue(models);
      const first = refreshConnectionState();
      // Mid-flight: connecting, models still empty (first check).
      expect(getConnectionState().status).toBe('connecting');
      await first;
      mockGetModels.mockResolvedValue([]);
      const second = refreshConnectionState();
      // Mid-flight of the second check: the FIRST check's models stay up.
      expect(getConnectionState()).toEqual({ status: 'connecting', models });
      await second;
    });

    it('probe failure → disconnected, no models, broadcast still sent', async () => {
      mockGetModels.mockRejectedValue(new Error('fetch failed'));

      await refreshConnectionState();

      expect(getConnectionState()).toEqual({ status: 'disconnected', models: [] });
      expect(mockNotifyChanged).toHaveBeenCalledWith('models');
    });

    it('auto-selects the first model when none is selected (persisted + broadcast as settings)', async () => {
      mockSettings.selectedModel = '';
      mockGetModels.mockResolvedValue(models);

      await refreshConnectionState();

      expect(mockUpdateSettings).toHaveBeenCalledWith({ selectedModel: 'm1' });
      expect(mockNotifyChanged).toHaveBeenCalledWith('settings');
      expect(getConnectionState().status).toBe('connected');
    });

    it('does not touch selectedModel when one is already selected', async () => {
      mockSettings.selectedModel = 'm2';
      mockGetModels.mockResolvedValue(models);

      await refreshConnectionState();

      expect(mockUpdateSettings).not.toHaveBeenCalled();
      expect(mockNotifyChanged).not.toHaveBeenCalledWith('settings');
    });

    it('an empty model list never auto-selects', async () => {
      mockGetModels.mockResolvedValue([]);

      await refreshConnectionState();

      expect(mockUpdateSettings).not.toHaveBeenCalled();
      expect(getConnectionState()).toEqual({ status: 'connected', models: [] });
    });

    it('a superseded check is discarded when it settles late', async () => {
      // Check A starts with a slow probe...
      let resolveA!: (m: Model[]) => void;
      mockGetModels.mockImplementationOnce(() => new Promise<Model[]>((resolve) => { resolveA = resolve; }));
      const checkA = refreshConnectionState();
      // ...check B issues and settles first with its own models.
      const modelsB: Model[] = [{ id: 'b1', name: 'backend-b', ownedBy: 'b' }];
      mockGetModels.mockResolvedValueOnce(modelsB);
      await refreshConnectionState();
      expect(getConnectionState().models).toEqual(modelsB);
      // A's late response must NOT overwrite B's state.
      resolveA(models);
      await checkA;
      expect(getConnectionState()).toEqual({ status: 'connected', models: modelsB });
    });

    it('never throws (the probe failure IS the state)', async () => {
      mockGetModels.mockRejectedValue(new Error('boom'));
      await expect(refreshConnectionState()).resolves.toBeUndefined();
    });
  });

  describe('getConnectionState', () => {
    it('returns a copy — mutating the result cannot poison the cache', async () => {
      mockGetModels.mockResolvedValue(models);
      await refreshConnectionState();

      const first = getConnectionState();
      first.models.push({ id: 'spoof', name: 'spoof', ownedBy: 'x' });
      first.status = 'connecting';

      expect(getConnectionState()).toEqual({ status: 'connected', models });
    });
  });

  describe('checkConnection', () => {
    it('resolves with the state once the check settles', async () => {
      mockGetModels.mockResolvedValue(models);

      const result = await checkConnection();

      expect(result).toEqual({ status: 'connected', models });
    });

    it('a superseded check resolves with the NEWER check\'s state (latest issued wins)', async () => {
      let resolveA!: (m: Model[]) => void;
      mockGetModels.mockImplementationOnce(() => new Promise<Model[]>((resolve) => { resolveA = resolve; }));
      const stale = checkConnection();
      const modelsB: Model[] = [{ id: 'b1', name: 'backend-b', ownedBy: 'b' }];
      mockGetModels.mockResolvedValueOnce(modelsB);
      const fresh = checkConnection();
      await fresh;
      resolveA(models);
      const result = await stale;
      expect(result.models).toEqual(modelsB);
    });
  });
});

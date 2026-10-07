import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AppSettings } from './settings.types.js';
import { DEFAULT_SETTINGS } from './settings.types.js';

// In-memory stand-in for `settings.data.ts` (which wraps electron-store —
// unavailable outside Electron).
const state = {
  settings: {} as Partial<AppSettings>,
};

vi.mock('./settings.data.js', () => ({
  readSettings: () => ({ ...DEFAULT_SETTINGS, ...state.settings }),
  writeSettings: (data: Partial<AppSettings>) => {
    state.settings = { ...state.settings, ...data };
  },
}));

let tmpDir: string;
vi.mock('../db/db.js', () => ({
  getDbDir: () => tmpDir,
}));

const mockSafeStorage = {
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((s: string) => Buffer.from(`enc:${s}`)),
  decryptString: vi.fn((b: Buffer) => (b as Buffer).toString().replace(/^enc:/, '')),
};
vi.mock('electron', () => ({
  safeStorage: mockSafeStorage,
  // The channel wrappers broadcast `data:changed` after each write — with
  // no open windows in the test env the broadcast is a no-op.
  BrowserWindow: { getAllWindows: () => [] },
}));

const mockIsModelDownloaded = vi.fn((_id: string) => false);
vi.mock('../embeddings/embeddings.js', () => ({
  isModelDownloaded: (id: string) => mockIsModelDownloaded(id),
}));

const { getSettings, updateSettings, resetSettings, getEmbeddingsConfig, toSnapshot, SETTINGS_EVENTS } =
  await import('./settings.js');

const apiKeyFile = () => path.join(tmpDir, 'apikey.enc');

describe('settings (main-process owner)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSafeStorage.isEncryptionAvailable.mockReturnValue(true);
    mockSafeStorage.encryptString.mockImplementation((s: string) => Buffer.from(`enc:${s}`));
    mockSafeStorage.decryptString.mockImplementation((b: Buffer) => (b as Buffer).toString().replace(/^enc:/, ''));
    state.settings = {};
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-settings-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('getSettings', () => {
    it('returns the stored settings merged over defaults, with the decrypted key', () => {
      state.settings = { temperature: 0.9 };
      fs.writeFileSync(apiKeyFile(), Buffer.from('enc:secret'));

      const result = getSettings();
      expect(result.temperature).toBe(0.9);
      expect(result.apiEndpoint).toBe(DEFAULT_SETTINGS.apiEndpoint);
      expect(result.apiKey).toBe('secret');
    });

    it('apiKey is undefined when no key file exists (never null)', () => {
      expect(getSettings().apiKey).toBeUndefined();
    });
  });

  describe('updateSettings', () => {
    it('merges known keys and returns the fresh full settings', () => {
      const result = updateSettings({ temperature: 0.5, systemPrompt: 'be brief' });
      expect(result.temperature).toBe(0.5);
      expect(result.systemPrompt).toBe('be brief');
      expect(result.maxTokens).toBe(DEFAULT_SETTINGS.maxTokens);
    });

    it('ignores junk keys not on the whitelist', () => {
      updateSettings({ ['junkKey' as never]: 'evil' } as Partial<AppSettings>);
      const onDisk = (state.settings as Record<string, unknown>)['junkKey'];
      expect(onDisk).toBeUndefined();
      expect(getSettings()).toEqual(expect.not.objectContaining({ junkKey: 'evil' } as object));
    });

    it('routes apiKey to the encrypted file, not settings.json', () => {
      updateSettings({ apiKey: 'secret' });
      expect(fs.readFileSync(apiKeyFile()).toString()).toBe('enc:secret');
      expect(state.settings['apiKey']).toBeUndefined();
      expect(getSettings().apiKey).toBe('secret');
    });

    it('clearing apiKey removes the key file', () => {
      fs.writeFileSync(apiKeyFile(), Buffer.from('enc:secret'));
      updateSettings({ apiKey: '' });
      expect(fs.existsSync(apiKeyFile())).toBe(false);
      expect(getSettings().apiKey).toBeUndefined();
    });

    it('throws a wrapped error when encryption is unavailable', () => {
      mockSafeStorage.isEncryptionAvailable.mockReturnValue(false);
      expect(() => updateSettings({ apiKey: 'secret' })).toThrow('System encryption is not available');
    });
  });

  describe('resetSettings', () => {
    it('restores defaults and clears the stored key', () => {
      fs.writeFileSync(apiKeyFile(), Buffer.from('enc:secret'));
      updateSettings({ temperature: 0.1, apiKey: 'secret' });

      const result = resetSettings();
      expect(result).toEqual(expect.objectContaining(DEFAULT_SETTINGS));
      expect(result.apiKey).toBeUndefined();
      expect(fs.existsSync(apiKeyFile())).toBe(false);
      // The on-disk state is exactly the defaults again.
      expect(state.settings).toEqual(DEFAULT_SETTINGS);
    });
  });

  describe('getEmbeddingsConfig', () => {
    it('maps AppSettings onto EmbeddingsConfig (field renames)', () => {
      state.settings = {
        embeddingsProvider: 'local',
        localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
        embeddingsMatchThreshold: 0.33,
        embeddingsMatchMargin: 0.04,
        autoClassifyEnabled: true,
      };

      const cfg = getEmbeddingsConfig();
      expect(cfg.embeddingsProvider).toBe('local');
      expect(cfg.localEmbeddingsModelId).toBe('Xenova/multilingual-e5-small');
      expect(cfg.matchThreshold).toBe(0.33);
      expect(cfg.matchMargin).toBe(0.04);
      expect(cfg.autoClassifyEnabled).toBe(true);
      // No `embeddingsMatchThreshold`-shaped key leaks into EmbeddingsConfig.
      expect(cfg).not.toHaveProperty('embeddingsMatchThreshold');
    });
  });

  describe('settings snapshot (derived device state)', () => {
    const channel = (name: string) => SETTINGS_EVENTS.find((e) => e.channel === name)!.handler as (...a: unknown[]) => { localEmbeddingsModelReady: boolean };

    it('reports localEmbeddingsModelReady from the on-disk check for the stored model id', () => {
      state.settings = { localEmbeddingsModelId: 'Xenova/multilingual-e5-small' };
      mockIsModelDownloaded.mockReturnValue(true);
      expect(toSnapshot(getSettings()).localEmbeddingsModelReady).toBe(true);
      expect(mockIsModelDownloaded).toHaveBeenCalledWith('Xenova/multilingual-e5-small');
    });

    it('is false when the model is not downloaded or no model id is stored', () => {
      state.settings = { localEmbeddingsModelId: 'm' };
      mockIsModelDownloaded.mockReturnValue(false);
      expect(toSnapshot(getSettings()).localEmbeddingsModelReady).toBe(false);
      state.settings = { localEmbeddingsModelId: undefined };
      mockIsModelDownloaded.mockReturnValue(true);
      expect(toSnapshot({ ...getSettings(), localEmbeddingsModelId: undefined }).localEmbeddingsModelReady).toBe(false);
    });

    it('settings:get / update / reset all return the snapshot, and readiness is never persisted', () => {
      state.settings = { localEmbeddingsModelId: 'm' };
      mockIsModelDownloaded.mockReturnValue(true);
      expect(channel('settings:get')().localEmbeddingsModelReady).toBe(true);
      expect(channel('settings:update')({ temperature: 0.1 }).localEmbeddingsModelReady).toBe(true);
      expect(channel('settings:reset')()).toHaveProperty('localEmbeddingsModelReady');
      expect(state.settings).not.toHaveProperty('localEmbeddingsModelReady');
    });
  });
});

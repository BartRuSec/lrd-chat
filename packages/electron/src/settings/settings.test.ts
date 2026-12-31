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

const {
  getSettings,
  updateSettings,
  resetSettings,
  getEmbeddingsConfig,
  toSnapshot,
  SETTINGS_EVENTS,
  onConnectionSettingsChanged,
  touchSecureStorage,
} = await import('./settings.js');

// The channel wrappers trigger a background re-probe through a module hook on
// connection-relevant writes (F4.2c) — settings no longer imports `../ai/ai.js`
// (`main.ts` wires the real `refreshConnectionState` into this hook at
// startup). Register a spy in its place: the module's DEFAULT listener is a
// no-op, so nothing touches `ai/` (or `BrowserWindow`) unless a listener is
// installed — this test file's ability to import `./settings.js` without
// mocking `../ai/ai.js` is itself the proof that the settings→ai edge is gone.
const mockConnectionListener = vi.fn();
onConnectionSettingsChanged(() => mockConnectionListener());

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

    it('fresh install (no apikey.enc): startup + reads never touch safeStorage / the keychain', () => {
      mockSafeStorage.isEncryptionAvailable.mockClear();
      mockSafeStorage.decryptString.mockClear();
      touchSecureStorage();
      getSettings();
      updateSettings({ apiKey: '' });
      expect(mockSafeStorage.isEncryptionAvailable).not.toHaveBeenCalled();
      expect(mockSafeStorage.decryptString).not.toHaveBeenCalled();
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

    it('persists apiKeyExpression as plain settings.json text and leaves apiKey untouched', () => {
      updateSettings({ apiKey: 'secret' });
      updateSettings({ apiKeyExpression: '${file:~/.keys/openai}' });
      expect(state.settings['apiKeyExpression']).toBe('${file:~/.keys/openai}');
      const result = getSettings();
      // Raw for the renderer — the expression is never resolved here; the literal stays on disk, undecrypted.
      expect(result.apiKeyExpression).toBe('${file:~/.keys/openai}');
      expect(result.apiKey).toBeUndefined();
      expect(fs.readFileSync(apiKeyFile()).toString()).toBe('enc:secret');
    });

    it('in Expression mode the keychain is not touched; Secret mode reads the literal again', () => {
      fs.writeFileSync(apiKeyFile(), Buffer.from('enc:secret'));
      updateSettings({ apiKeyExpression: '${env:X}' });
      mockSafeStorage.decryptString.mockClear();
      expect(getSettings().apiKey).toBeUndefined();
      expect(mockSafeStorage.decryptString).not.toHaveBeenCalled();
      updateSettings({ apiKeyExpression: '' });
      expect(getSettings().apiKey).toBe('secret');
    });

    it('clearing apiKeyExpression with an empty string is allowed', () => {
      updateSettings({ apiKeyExpression: '${env:X}' });
      expect(updateSettings({ apiKeyExpression: '' }).apiKeyExpression).toBe('');
    });

    it('rejects an apiKeyExpression that is not exactly one expression', () => {
      expect(() => updateSettings({ apiKeyExpression: 'sk-literal' })).toThrow('Invalid apiKeyExpression');
      expect(() => updateSettings({ apiKeyExpression: 'Bearer ${env:X}' })).toThrow('Invalid apiKeyExpression');
      expect(() => updateSettings({ apiKeyExpression: 5 as unknown as string })).toThrow('Invalid apiKeyExpression');
    });

    it('a literal apiKey that looks like an expression is stored and returned verbatim', () => {
      updateSettings({ apiKey: '${env:HOME}' });
      expect(getSettings().apiKey).toBe('${env:HOME}');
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

    it('rejects temperature out of [0, 2] range', () => {
      expect(() => updateSettings({ temperature: -1 })).toThrow('Invalid temperature');
      expect(() => updateSettings({ temperature: 3 })).toThrow('Invalid temperature');
    });

    it('accepts temperature at range boundaries', () => {
      expect(updateSettings({ temperature: 0 }).temperature).toBe(0);
      expect(updateSettings({ temperature: 2 }).temperature).toBe(2);
    });

    it('rejects maxTokens that is not a positive integer or exceeds the cap', () => {
      expect(() => updateSettings({ maxTokens: 0 })).toThrow('Invalid maxTokens');
      expect(() => updateSettings({ maxTokens: -5 })).toThrow('Invalid maxTokens');
      expect(() => updateSettings({ maxTokens: 1.5 })).toThrow('Invalid maxTokens');
      expect(() => updateSettings({ maxTokens: 1_000_001 })).toThrow('Invalid maxTokens');
    });

    it('accepts maxTokens at boundaries (1 and 1_000_000)', () => {
      expect(updateSettings({ maxTokens: 1 }).maxTokens).toBe(1);
      expect(updateSettings({ maxTokens: 1_000_000 }).maxTokens).toBe(1_000_000);
    });

    it('rejects apiEndpoint that is not a valid http(s) URL', () => {
      expect(() => updateSettings({ apiEndpoint: 'not a url' })).toThrow('Invalid apiEndpoint');
      expect(() => updateSettings({ apiEndpoint: 'ftp://example.com' })).toThrow('Invalid apiEndpoint');
      expect(() => updateSettings({ apiEndpoint: '' })).toThrow('Invalid apiEndpoint');
    });

    it('accepts valid http and https endpoints', () => {
      expect(updateSettings({ apiEndpoint: 'http://localhost:8000/v1' }).apiEndpoint).toBe('http://localhost:8000/v1');
      expect(updateSettings({ apiEndpoint: 'https://api.openai.com/v1' }).apiEndpoint).toBe('https://api.openai.com/v1');
    });

    it('rejects embeddingsMatchThreshold / embeddingsMatchMargin outside [0, 1]', () => {
      expect(() => updateSettings({ embeddingsMatchThreshold: -0.1 })).toThrow('Invalid embeddingsMatchThreshold');
      expect(() => updateSettings({ embeddingsMatchThreshold: 1.5 })).toThrow('Invalid embeddingsMatchThreshold');
      expect(() => updateSettings({ embeddingsMatchMargin: -0.1 })).toThrow('Invalid embeddingsMatchMargin');
      expect(() => updateSettings({ embeddingsMatchMargin: 2 })).toThrow('Invalid embeddingsMatchMargin');
    });

    it('rejects non-boolean values for boolean settings', () => {
      expect(() => updateSettings({ autoClassifyEnabled: 'yes' as never })).toThrow('Invalid autoClassifyEnabled');
      expect(() => updateSettings({ reasoningEnabled: 1 as never })).toThrow('Invalid reasoningEnabled');
    });

    it('rejects non-string values for string settings', () => {
      expect(() => updateSettings({ systemPrompt: 42 as never })).toThrow('Invalid systemPrompt');
      expect(() => updateSettings({ selectedModel: true as never })).toThrow('Invalid selectedModel');
      expect(() => updateSettings({ mcpEnvBlocklist: ['AWS_*'] as never })).toThrow('Invalid mcpEnvBlocklist');
    });

    it('rejects invalid apiType', () => {
      expect(() => updateSettings({ apiType: 'gemini' as never })).toThrow('Invalid apiType');
    });

    it('rejects invalid embeddingsProvider', () => {
      expect(() => updateSettings({ embeddingsProvider: 'cloud' as never })).toThrow('Invalid embeddingsProvider');
    });

    it('rejects contextTokens that is not an integer >= 1', () => {
      expect(() => updateSettings({ contextTokens: 0 })).toThrow('Invalid contextTokens');
      expect(() => updateSettings({ contextTokens: -100 })).toThrow('Invalid contextTokens');
      expect(() => updateSettings({ contextTokens: 1.5 })).toThrow('Invalid contextTokens');
    });
  });

  describe('firstChunkTimeoutSeconds', () => {
    it('rejects values that are not an integer in [1, 3600]', () => {
      expect(() => updateSettings({ firstChunkTimeoutSeconds: 0 })).toThrow('Invalid firstChunkTimeoutSeconds');
      expect(() => updateSettings({ firstChunkTimeoutSeconds: 1.5 })).toThrow('Invalid firstChunkTimeoutSeconds');
      expect(() => updateSettings({ firstChunkTimeoutSeconds: 3601 })).toThrow('Invalid firstChunkTimeoutSeconds');
    });

    it('defaults to 300 and persists a valid write', () => {
      expect(getSettings().firstChunkTimeoutSeconds).toBe(300);
      updateSettings({ firstChunkTimeoutSeconds: 900 });
      expect(getSettings().firstChunkTimeoutSeconds).toBe(900);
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

  describe('connection re-check trigger (settings:update / settings:reset)', () => {
    const channelHandler = (name: string): ((...args: unknown[]) => unknown) | undefined =>
      SETTINGS_EVENTS.find((e) => e.channel === name)?.handler as
        | ((...args: unknown[]) => unknown)
        | undefined;
    const update = (partial: Parameters<typeof updateSettings>[0]): unknown => {
      const handler = channelHandler('settings:update');
      if (!handler) throw new Error('settings:update not registered');
      return handler(partial);
    };
    const reset = (): unknown => {
      const handler = channelHandler('settings:reset');
      if (!handler) throw new Error('settings:reset not registered');
      return handler();
    };

    it('re-probes when the endpoint changes', () => {
      update({ apiEndpoint: 'http://localhost:9999/v1' });
      expect(mockConnectionListener).toHaveBeenCalledTimes(1);
    });

    it('re-probes when the API key or type changes', () => {
      update({ apiKey: 'secret' });
      update({ apiType: 'anthropic' });
      expect(mockConnectionListener).toHaveBeenCalledTimes(2);
    });

    it('does not re-probe for unrelated settings', () => {
      update({ temperature: 0.3, systemPrompt: 'be brief', selectedModel: 'm2' });
      expect(mockConnectionListener).not.toHaveBeenCalled();
    });

    it('does not re-probe when the relevant values are unchanged', () => {
      update({ apiEndpoint: DEFAULT_SETTINGS.apiEndpoint });
      expect(mockConnectionListener).not.toHaveBeenCalled();
    });

    it('a reset that moves endpoint/key/type re-probes; a no-op reset does not', () => {
      expect(reset()).toBeDefined(); // already at defaults — no change
      expect(mockConnectionListener).not.toHaveBeenCalled();

      update({ apiEndpoint: 'http://localhost:9999/v1' });
      reset();
      expect(mockConnectionListener).toHaveBeenCalledTimes(2);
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
    const channel = (name: string) => {
      const event = SETTINGS_EVENTS.find((e) => e.channel === name);
      if (!event) throw new Error(`no settings channel '${name}'`);
      return event.handler as (...a: unknown[]) => { localEmbeddingsModelReady: boolean };
    };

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
      expect(state.settings).not.toHaveProperty('embeddingsReady');
      expect(state.settings).not.toHaveProperty('autoClassifyActive');
    });

    describe('embeddingsReady / autoClassifyActive', () => {
      const snap = (partial: Record<string, unknown>, modelDownloaded = false) => {
        mockIsModelDownloaded.mockReturnValue(modelDownloaded);
        state.settings = { localEmbeddingsModelId: 'm', ...partial };
        return toSnapshot(getSettings());
      };

      it('local provider is ready exactly when its model is on disk', () => {
        expect(snap({ embeddingsProvider: 'local' }, true).embeddingsReady).toBe(true);
        expect(snap({ embeddingsProvider: 'local' }, false).embeddingsReady).toBe(false);
      });

      it('api provider needs an OpenAI-type endpoint and a non-blank model name', () => {
        expect(snap({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: 'text-embedding-3-small' }).embeddingsReady).toBe(true);
        expect(snap({ embeddingsProvider: 'api', apiType: 'anthropic', embeddingsModel: 'x' }).embeddingsReady).toBe(false);
        expect(snap({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: '   ' }).embeddingsReady).toBe(false);
        expect(snap({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: undefined }).embeddingsReady).toBe(false);
      });

      it('an api provider is ready regardless of whether the local model is on disk', () => {
        expect(snap({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: 'm' }, false).embeddingsReady).toBe(true);
      });

      it('autoClassifyActive is the master switch (unset = on) AND embeddingsReady', () => {
        expect(snap({ embeddingsProvider: 'local', autoClassifyEnabled: undefined }, true).autoClassifyActive).toBe(true);
        expect(snap({ embeddingsProvider: 'local', autoClassifyEnabled: true }, true).autoClassifyActive).toBe(true);
        expect(snap({ embeddingsProvider: 'local', autoClassifyEnabled: false }, true).autoClassifyActive).toBe(false);
        // switch on, but nothing usable: still off
        expect(snap({ embeddingsProvider: 'local', autoClassifyEnabled: true }, false).autoClassifyActive).toBe(false);
      });
    });
  });
});

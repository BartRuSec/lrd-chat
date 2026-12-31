import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import SettingsPanel from './SettingsPanel';
import { DEFAULT_API_ENDPOINT } from '@lrd-chat/shared/constants';
import { useUiStore } from '../../stores/uiStore';
import type { Category } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

const mockUpdateSetting = vi.fn();
const mockResetSettings = vi.fn();
// The endpoint-switch reset is now a body-local function (abort + clear the
// persisted selectedModel via updateSetting) — the test controls its
// settling through mockUpdateSetting.
const mockCheckConnection = vi.fn().mockResolvedValue({ status: 'connected', models: [] });

const mockSettings = {
  // The loaded snapshot: the shell gates on it, the body seeds its
  // `useState` fields from it.
  settings: {
    apiEndpoint: DEFAULT_API_ENDPOINT,
    apiKey: DEFAULT_API_ENDPOINT,
    systemPrompt: 'You are a helpful assistant.',
    temperature: 0.7,
    maxTokens: 4096,
    contextTokens: 32768,
    selectedModel: '',
    apiType: 'openai' as const,
    embeddingsProvider: 'local' as 'local' | 'api',
    localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
    localEmbeddingsModelReady: false,
    embeddingsModel: '',
  },
  // loadSettings() has "resolved" — required so the panel renders at all
  // (the shell early-returns a spinner until loaded).
  loaded: true,
  update: mockUpdateSetting,
  reset: mockResetSettings,
};

vi.mock('../../hooks/useSettings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useSettings')>()),
  useSettings: () => mockSettings,
}));

vi.mock('../../hooks/useConnection', () => ({
  useConnection: () => ({ status: 'connected', models: [] }),
  checkConnection: (...args: unknown[]) => mockCheckConnection(...args),
}));

// The panel's (and its EmbeddingsSettingsSection's) mount-time reads:
// categories feed the Anthropic-switch warning, settings carry the
// embeddings readiness (default not-ready, mirroring mockSettings).
const categoryList: Category[] = [];

// Mock the backend API for the settings panel's direct embed/calibration probes.
setEventsChannel({
  getSettings: vi.fn().mockResolvedValue({
    apiEndpoint: DEFAULT_API_ENDPOINT,
    systemPrompt: '',
    temperature: 0.7,
    maxTokens: 4096,
    selectedModel: '',
    apiType: 'openai',
    localEmbeddingsModelReady: false,
  }),
  testConnection: vi.fn().mockResolvedValue({ ok: true, errorKind: null }),
  getCategories: vi.fn(async () => [...categoryList]),
  saveApiKey: vi.fn().mockResolvedValue(undefined),
  loadApiKey: vi.fn().mockResolvedValue(null),
  mcpList: vi.fn().mockResolvedValue([]),
  mcpStatus: vi.fn().mockResolvedValue([]),
  listLocalEmbeddingModels: vi.fn().mockResolvedValue([]),
  downloadLocalEmbeddingModel: vi.fn().mockResolvedValue(undefined),
  onEmbedDownloadProgress: vi.fn(() => () => {}),
  checkCalibrationEligibility: vi.fn().mockResolvedValue({ eligible: false, qualifyingCategoryCount: 0, totalLabeledSessions: 0, perCategory: [] }),
  calibrateMatching: vi.fn(),
  onCentroidRebuildStatus: vi.fn(() => () => {}),
  refreshCentroids: vi.fn().mockResolvedValue(undefined),
});

const getEndpointInput = () => document.getElementById('api-endpoint') as HTMLInputElement;
const getMaxTokensInput = () => document.getElementById('max-tokens') as HTMLInputElement;

describe('SettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckConnection.mockResolvedValue({ status: 'connected', models: [] });
    useUiStore.setState({ theme: { mode: 'dark', skin: 'graphite' }, toasts: [] });
    categoryList.length = 0;
  });

  it('renders settings form', async () => {
    await renderSettled(<SettingsPanel />);

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Temperature: 0.7')).toBeInTheDocument();
  });

  it('changes the selected color skin', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Color skin/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Ocean' }));

    expect(useUiStore.getState().theme.skin).toBe('ocean');
  });

  it('renders the API type Select with OpenAI/Anthropic options', async () => {
    await renderSettled(<SettingsPanel />);

    const select = screen.getByRole('combobox', { name: /API type/ });
    expect(select).toBeInTheDocument();

    // MUI only mounts the options while the popup is open
    fireEvent.mouseDown(select);
    expect(screen.getByRole('option', { name: 'OpenAI' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Anthropic' })).toBeInTheDocument();
  });

  it('selecting Anthropic persists apiType, resets, then reloads the model list', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));

    expect(mockUpdateSetting).toHaveBeenCalledWith('apiType', 'anthropic');
    // The reset runs only after apiType is persisted, the reload only after the reset settles.
    await waitFor(() => {
      expect(mockUpdateSetting).toHaveBeenCalledWith('selectedModel', '');
      expect(mockCheckConnection).toHaveBeenCalled();
    });
  });

  it('selecting the current apiType is a no-op', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'OpenAI' }));

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('apiType', 'openai');
    expect(mockUpdateSetting).not.toHaveBeenCalledWith('selectedModel', '');
  });

  it('switching to Anthropic while on API embeddings mode with a category active warns that categorization is now disabled', async () => {
    mockSettings.settings.embeddingsProvider = 'api';
    categoryList.push({ id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 });
    try {
      await renderSettled(<SettingsPanel />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
      fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));

      expect(useUiStore.getState().toasts[0]).toMatchObject({
        severity: 'warning',
        message: 'Anthropic API — automatic categorization disabled for all categories.',
      });
    } finally {
      mockSettings.settings.embeddingsProvider = 'local';
    }
  });

  it('switching to Anthropic with no auto-classify categories active shows no warning', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));

    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('switching to Anthropic while on LOCAL embeddings mode shows no warning, even with a category active', async () => {
    categoryList.push({ id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 });
    await renderSettled(<SettingsPanel />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));

    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('Save button removed; Reset button remains', async () => {
    await renderSettled(<SettingsPanel />);

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
  });

  it('blur valid endpoint saves immediately (no aria-invalid)', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());

    expect(mockUpdateSetting).toHaveBeenCalledWith('apiEndpoint', DEFAULT_API_ENDPOINT);
    expect(getEndpointInput()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('blur invalid endpoint blocks save + red border', async () => {
    await renderSettled(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('apiEndpoint', 'not-a-valid-url');
    expect(endpointInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('blur invalid maxTokens blocks save + red border', async () => {
    await renderSettled(<SettingsPanel />);

    const maxTokensInput = getMaxTokensInput();
    fireEvent.change(maxTokensInput, { target: { value: '0' } });
    fireEvent.blur(maxTokensInput);

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('maxTokens', 0);
    expect(maxTokensInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('lets maxTokens be cleared instead of snapping back to 0', async () => {
    await renderSettled(<SettingsPanel />);

    const maxTokensInput = getMaxTokensInput();
    fireEvent.change(maxTokensInput, { target: { value: '' } });

    expect(maxTokensInput).toHaveValue('');
  });

  it('strips non-digits and leading zeros as maxTokens is typed', async () => {
    await renderSettled(<SettingsPanel />);

    const maxTokensInput = getMaxTokensInput();
    fireEvent.change(maxTokensInput, { target: { value: '0abc32638' } });

    expect(maxTokensInput).toHaveValue('32638');
  });

  it('saves a maxTokens above the old 8192 cap', async () => {
    await renderSettled(<SettingsPanel />);

    const maxTokensInput = getMaxTokensInput();
    fireEvent.change(maxTokensInput, { target: { value: '131072' } });
    fireEvent.blur(maxTokensInput);

    // Save-on-blur is an awaited sequential IPC round-trip.
    await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('maxTokens', 131072));
    expect(maxTokensInput).toHaveAttribute('aria-invalid', 'false');
  });

  it('skips an emptied contextTokens instead of persisting 0', async () => {
    await renderSettled(<SettingsPanel />);

    const contextInput = document.getElementById('context-tokens') as HTMLInputElement;
    fireEvent.change(contextInput, { target: { value: '' } });
    fireEvent.blur(contextInput);

    await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('maxTokens', 4096));
    expect(mockUpdateSetting).not.toHaveBeenCalledWith('contextTokens', 0);
    // The field snaps back to the stored value instead of showing an empty
    // box while the app keeps using the old one.
    expect(contextInput).toHaveValue(String(mockSettings.settings.contextTokens));
  });

  it('renders both token fields as plain inputs (no number spinner)', async () => {
    await renderSettled(<SettingsPanel />);

    expect(getMaxTokensInput()).not.toHaveAttribute('type', 'number');
    expect(document.getElementById('context-tokens')).not.toHaveAttribute('type', 'number');
  });

  it('both-valid blur saves all guarded fields', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());

    // Awaiting the last write means every earlier one has landed too.
    await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('maxTokens', 4096));
    expect(mockUpdateSetting).toHaveBeenCalledWith('apiEndpoint', DEFAULT_API_ENDPOINT);
    // An unchanged literal is not rewritten (each write touches the keychain).
    expect(mockUpdateSetting).not.toHaveBeenCalledWith('apiKey', expect.anything());
    expect(mockUpdateSetting).toHaveBeenCalledWith('systemPrompt', 'You are a helpful assistant.');
  });

  it('blurring the API key field alone saves it, without touching any other field', async () => {
    // The most common real path: the user pastes a key and tabs/clicks away
    // from that field specifically — they never touch the endpoint or token
    // fields. The API Key TextField must carry its own onBlur.
    await renderSettled(<SettingsPanel />);
    const apiKeyInput = document.getElementById('api-key') as HTMLInputElement;
    fireEvent.change(apiKeyInput, { target: { value: 'sk-new' } });
    fireEvent.blur(apiKeyInput);

    await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('apiKey', 'sk-new'));
  });

  it('clearing a previously-saved API key persists the empty value (e.g. a keyless gateway)', async () => {
    // apiKey starts non-empty (a key was saved before) — clearing the field
    // and blurring must still push '' through, so the keychain file is
    // actually removed rather than silently keeping the stale key.
    mockSettings.settings.apiKey = 'sk-existing';
    mockSettings.loaded = true;
    try {
      await renderSettled(<SettingsPanel />);
      const apiKeyInput = document.getElementById('api-key') as HTMLInputElement;
      fireEvent.change(apiKeyInput, { target: { value: '' } });
      fireEvent.blur(apiKeyInput);

      await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('apiKey', ''));
    } finally {
      mockSettings.settings.apiKey = DEFAULT_API_ENDPOINT;
      mockSettings.loaded = true;
    }
  });

  it('blur saves a brand-new API key once loadSettings has resolved, even with none stored', async () => {
    // No key was ever stored (apiKey stays falsy after load) — the panel
    // only renders once settingsLoaded, so the key field always starts from
    // the restored (possibly empty) value; no separate "loaded" guard.
    mockSettings.settings.apiKey = '';
    mockSettings.loaded = true;
    try {
      await renderSettled(<SettingsPanel />);
      // No readable secret → Expression is the default (keychain untouched); Secret mode needs an explicit untick.
      const expressionBox = screen.getByRole('checkbox', { name: 'API Key expression' });
      expect(expressionBox).toBeChecked();
      fireEvent.click(expressionBox);
      const apiKeyInput = document.getElementById('api-key') as HTMLInputElement;
      fireEvent.change(apiKeyInput, { target: { value: 'sk-new' } });
      fireEvent.blur(apiKeyInput);

      await waitFor(() => expect(mockUpdateSetting).toHaveBeenCalledWith('apiKey', 'sk-new'));
    } finally {
      mockSettings.settings.apiKey = DEFAULT_API_ENDPOINT;
      mockSettings.loaded = true;
    }
  });

  it('reset clears error flags', async () => {
    await renderSettled(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);
    expect(endpointInput).toHaveAttribute('aria-invalid', 'true');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    });

    expect(document.getElementById('api-endpoint')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('blur with a changed endpoint reloads the model list only after the reset', async () => {
    await renderSettled(<SettingsPanel />);

    let resolveReset!: () => void;
    // The reset's awaited step is the selectedModel write — hold ONLY that
    // one pending (the save-on-blur writes above it must still resolve).
    mockUpdateSetting.mockImplementation((key: string) => {
      if (key === 'selectedModel') {
        return new Promise<void>((resolve) => { resolveReset = resolve; });
      }
      return Promise.resolve();
    });

    const input = getEndpointInput();
    fireEvent.change(input, { target: { value: 'http://localhost:1234/v1' } });
    fireEvent.blur(input);

    // reset must run before the reload check is scheduled
    await waitFor(() => {
      expect(mockUpdateSetting).toHaveBeenCalledWith('selectedModel', '');
      expect(mockCheckConnection).not.toHaveBeenCalled();
    });

    resolveReset();
    await waitFor(() => {
      expect(mockCheckConnection).toHaveBeenCalledTimes(1);
    });
  });

  it('blur without a changed endpoint does not reload the model list', async () => {
    await renderSettled(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());   // endpoint equals the persisted one

    // flush the async onBlur handler's synchronous portion
    await Promise.resolve();

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('selectedModel', '');
    expect(mockCheckConnection).not.toHaveBeenCalled();
  });

  it('invalid endpoint does not trigger endpoint-switch reset', async () => {
    await renderSettled(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    // Differs from the persisted (default) endpoint, but is invalid.
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('selectedModel', '');
  });

  it('renders API key field', async () => {
    await renderSettled(<SettingsPanel />);

    // The keychain field's MUI label reads "API Key" — label-text matching in
    // @testing-library/dom@10 is exact (case-sensitive), so the query uses
    // the label's actual text.
    expect(screen.getByLabelText('API Key')).toBeInTheDocument();
  });

  it('renders Test connection button', async () => {
    await renderSettled(<SettingsPanel />);

    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
  });

  it('renders Reset button', async () => {
    await renderSettled(<SettingsPanel />);

    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
  });
  describe('section cards + label associations', () => {
    it('renders the four bordered section cards in order', async () => {
      await renderSettled(<SettingsPanel />);
      const ids = [
        'settings-section-mcp-servers',
        'settings-section-connection',
        'settings-section-generation',
        'settings-section-appearance',
        'settings-section-advanced',
      ];
      for (const id of ids) {
        expect(screen.getByTestId(id)).toBeInTheDocument();
      }
    });

    it('renders the MCP Servers section inside the panel with the Add Server action', async () => {
      await renderSettled(<SettingsPanel />);
      const section = screen.getByTestId('settings-section-mcp-servers');
      expect(within(section).getByRole('button', { name: 'Add Server' })).toBeInTheDocument();
    });

    it('associates the MUI "API Endpoint" label with the endpoint input', async () => {
      await renderSettled(<SettingsPanel />);
      const field = screen.getByLabelText('API Endpoint');
      expect(field).toHaveAttribute('id', 'api-endpoint');
      expect(field).toBe(getEndpointInput());
    });

    it('associates the MUI "API Key" label with the keychain input (id "api-key")', async () => {
      await renderSettled(<SettingsPanel />);
      const field = screen.getByLabelText('API Key');
      expect(field).toHaveAttribute('id', 'api-key');
      expect(field).toHaveAttribute('type', 'password');
    });

    it('associates the MUI "Max Tokens" label with the max-tokens input', async () => {
      await renderSettled(<SettingsPanel />);
      const field = screen.getByLabelText('Max Tokens');
      expect(field).toHaveAttribute('id', 'max-tokens');
      expect(field).toBe(getMaxTokensInput());
    });

    it('renders the Edit System Prompt button inside the Generation section', async () => {
      await renderSettled(<SettingsPanel />);
      const section = screen.getByTestId('settings-section-generation');
      expect(within(section).getByRole('button', { name: 'Edit System Prompt' })).toBeInTheDocument();
      expect(within(section).getByLabelText('Max Tokens')).toBeInTheDocument();
    });
  });

});

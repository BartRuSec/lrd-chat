import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SettingsPanel from './SettingsPanel';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { useUiStore } from '../stores/uiStore';

const mockUpdateSetting = vi.fn();
const mockResetSettings = vi.fn();
const mockSwitchModel = vi.fn().mockResolvedValue(undefined);
const mockCheckBackendConnection = vi.fn().mockResolvedValue(undefined);
const mockResetForEndpointSwitch = vi.fn().mockResolvedValue(undefined);

const mockSettings = {
  apiEndpoint: DEFAULT_API_ENDPOINT,
  // A truthy apiKey on the store — required so the blur-save guard
  // `if (apiKey)` persists the key (and the "all guarded fields" test can
  // assert the apiKey call).
  apiKey: DEFAULT_API_ENDPOINT,
  systemPrompt: 'You are a helpful assistant.',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai' as const,
  connectionStatus: 'disconnected' as const,
  updateSetting: mockUpdateSetting,
  resetSettings: mockResetSettings,
  switchModel: mockSwitchModel,
  testConnection: vi.fn().mockResolvedValue({ ok: true }),
  resetForEndpointSwitch: mockResetForEndpointSwitch,
  checkBackendConnection: mockCheckBackendConnection,
};

vi.mock('../hooks/useSettings', () => ({
  useSettings: () => mockSettings,
}));

// Mock window.electron for model fetching. `saveApiKey` / `loadApiKey` are
// required: on blur the panel calls updateSetting('apiKey', …) which invokes
// electron.saveApiKey(...) synchronously — without it a TypeError is thrown
// before the returned promise's .catch can run.
vi.stubGlobal('electron', {
  getAvailableModels: vi.fn().mockResolvedValue([
    { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
  ]),
  saveApiKey: vi.fn().mockResolvedValue(undefined),
  loadApiKey: vi.fn().mockResolvedValue(null),
  mcpList: vi.fn().mockResolvedValue([]),
  mcpStatus: vi.fn().mockResolvedValue([]),
});

const getEndpointInput = () => document.getElementById('api-endpoint') as HTMLInputElement;
const getMaxTokensInput = () => document.getElementById('max-tokens') as HTMLInputElement;

describe('SettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckBackendConnection.mockResolvedValue(undefined);
    useUiStore.setState({ theme: { mode: 'dark', skin: 'graphite' } });
  });

  it('renders settings form', () => {
    render(<SettingsPanel />);

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Temperature: 0.7')).toBeInTheDocument();
  });

  it('changes the selected color skin', () => {
    render(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Color skin/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Ocean' }));

    expect(useUiStore.getState().theme.skin).toBe('ocean');
  });

  it('renders the API type Select with OpenAI/Anthropic options', () => {
    render(<SettingsPanel />);

    const select = screen.getByRole('combobox', { name: /API type/ });
    expect(select).toBeInTheDocument();

    // MUI only mounts the options while the popup is open
    fireEvent.mouseDown(select);
    expect(screen.getByRole('option', { name: 'OpenAI' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Anthropic' })).toBeInTheDocument();
  });

  it('selecting Anthropic persists apiType, resets, then reloads the model list', async () => {
    render(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));

    expect(mockUpdateSetting).toHaveBeenCalledWith('apiType', 'anthropic');
    expect(mockResetForEndpointSwitch).toHaveBeenCalled();
    // The reload check runs only after the reset settles (not synchronously).
    await waitFor(() => {
      expect(mockCheckBackendConnection).toHaveBeenCalled();
    });
  });

  it('selecting the current apiType is a no-op', () => {
    render(<SettingsPanel />);

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /API type/ }));
    fireEvent.click(screen.getByRole('option', { name: 'OpenAI' }));

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('apiType', 'openai');
    expect(mockResetForEndpointSwitch).not.toHaveBeenCalled();
  });

  it('Save button removed; Reset button remains', () => {
    render(<SettingsPanel />);

    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
  });

  it('blur valid endpoint saves immediately (no aria-invalid)', () => {
    render(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());

    expect(mockUpdateSetting).toHaveBeenCalledWith('apiEndpoint', DEFAULT_API_ENDPOINT);
    expect(getEndpointInput()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('blur invalid endpoint blocks save + red border', () => {
    render(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('apiEndpoint', 'not-a-valid-url');
    expect(endpointInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('blur invalid maxTokens blocks save + red border', () => {
    render(<SettingsPanel />);

    const maxTokensInput = getMaxTokensInput();
    fireEvent.change(maxTokensInput, { target: { value: '0' } });
    fireEvent.blur(maxTokensInput);

    expect(mockUpdateSetting).not.toHaveBeenCalledWith('maxTokens', 0);
    expect(maxTokensInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('both-valid blur saves all guarded fields', () => {
    render(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());

    expect(mockUpdateSetting).toHaveBeenCalledWith('apiEndpoint', DEFAULT_API_ENDPOINT);
    expect(mockUpdateSetting).toHaveBeenCalledWith('apiKey', DEFAULT_API_ENDPOINT);
    expect(mockUpdateSetting).toHaveBeenCalledWith('systemPrompt', 'You are a helpful assistant.');
    expect(mockUpdateSetting).toHaveBeenCalledWith('maxTokens', 4096);
  });

  it('reset clears error flags', () => {
    render(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);
    expect(endpointInput).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));

    expect(document.getElementById('api-endpoint')).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('blur with a changed endpoint reloads the model list only after the reset', async () => {
    render(<SettingsPanel />);

    let resolveReset!: () => void;
    mockResetForEndpointSwitch.mockImplementationOnce(() =>
      new Promise<void>((resolve) => { resolveReset = resolve; }));

    const input = getEndpointInput();
    fireEvent.change(input, { target: { value: 'http://localhost:1234/v1' } });
    fireEvent.blur(input);

    // reset must run before the reload check is scheduled
    await waitFor(() => {
      expect(mockResetForEndpointSwitch).toHaveBeenCalledTimes(1);
      expect(mockCheckBackendConnection).not.toHaveBeenCalled();
    });

    resolveReset();
    await waitFor(() => {
      expect(mockCheckBackendConnection).toHaveBeenCalledTimes(1);
    });
  });

  it('blur without a changed endpoint does not reload the model list', async () => {
    render(<SettingsPanel />);

    fireEvent.blur(getEndpointInput());   // endpoint equals the persisted one

    // flush the async onBlur handler's synchronous portion
    await Promise.resolve();

    expect(mockResetForEndpointSwitch).not.toHaveBeenCalled();
    expect(mockCheckBackendConnection).not.toHaveBeenCalled();
  });

  it('invalid endpoint does not trigger endpoint-switch reset', () => {
    render(<SettingsPanel />);

    const endpointInput = getEndpointInput();
    // Differs from the persisted (default) endpoint, but is invalid.
    fireEvent.change(endpointInput, { target: { value: 'not-a-valid-url' } });
    fireEvent.blur(endpointInput);

    expect(mockResetForEndpointSwitch).not.toHaveBeenCalled();
  });

  it('renders API key field', () => {
    render(<SettingsPanel />);

    expect(screen.getByLabelText('API key')).toBeInTheDocument();
  });

  it('renders Test connection button', () => {
    render(<SettingsPanel />);

    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
  });

  it('renders Reset button', () => {
    render(<SettingsPanel />);

    expect(screen.getByRole('button', { name: 'Reset' })).toBeInTheDocument();
  });
});

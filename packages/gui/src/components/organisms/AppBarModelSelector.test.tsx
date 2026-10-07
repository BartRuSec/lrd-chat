import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AppBarModelSelector from './AppBarModelSelector';
import type { Model, ConnectionStatus } from '../../types';

// ── Mock store state (mutable) ──────────────────────────────────────────────
const mockModels: Model[] = [
  { id: 'm1', name: 'gpt-4', ownedBy: 'openai' },
  { id: 'm2', name: 'claude-3', ownedBy: 'anthropic' },
  { id: 'm3', name: 'llama-3', ownedBy: 'meta' },
];

const mockStoreState = {
  selectedModel: 'm1',
};

// The main process's OWNED connection state — the useConnection hook serves
// this (a mount read + `data:changed` re-reads against `ai:connectionState`).
const mockConnectionState = {
  status: 'connected' as ConnectionStatus,
  models: mockModels,
};

const mockUpdateBackendSettings = vi.fn().mockResolvedValue(undefined);
const mockCheckConnection = vi.fn().mockResolvedValue({ status: 'connected', models: mockModels });

const mockUiState = {
  openSettings: vi.fn(),
  // A failed model switch now raises a toast instead of calling a drilled prop.
  showToast: vi.fn(),
};

const lastToastMessage = (): string | undefined =>
  mockUiState.showToast.mock.calls[mockUiState.showToast.mock.calls.length - 1]?.[0]?.message as string | undefined;

vi.mock('../../hooks/useConnection', () => ({
  useConnection: () => ({
    status: mockConnectionState.status,
    models: mockConnectionState.models,
  }),
  checkConnection: (...args: unknown[]) => mockCheckConnection(...args),
}));

vi.mock('../../hooks/useBackendSettings', () => ({
  useBackendSettings: () => ({ settings: { selectedModel: mockStoreState.selectedModel } }),
  updateBackendSettings: (...args: unknown[]) => mockUpdateBackendSettings(...args),
}));

vi.mock('../../stores/uiStore', () => ({
  useUiStore: Object.assign(
    vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
      selector(mockUiState as unknown as Record<string, unknown>),
    ),
    { getState: () => mockUiState },
  ),
}));

describe('AppBarModelSelector — connected state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = 'm1';
    mockConnectionState.models = mockModels;
    mockConnectionState.status = 'connected';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'connected', models: mockConnectionState.models });
    mockUiState.openSettings.mockClear();
  });

  it('renders enabled Autocomplete with model name populated', async () => {
    render(<AppBarModelSelector />);

    await waitFor(() => {
      const combobox = screen.getByRole('combobox');
      expect(combobox).toHaveValue('gpt-4');
    });
    expect(screen.getByRole('combobox')).not.toBeDisabled();
  });

  it('shows no hint text when connected', () => {
    render(<AppBarModelSelector />);

    expect(screen.queryByText('Not connected to the AI backend')).not.toBeInTheDocument();
    expect(screen.queryByText('Open Settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Retry')).not.toBeInTheDocument();
  });

  it('displays ownedBy chips in dropdown options', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await waitFor(() => {
      expect(screen.getByText('openai')).toBeInTheDocument();
      expect(screen.getByText('anthropic')).toBeInTheDocument();
      expect(screen.getByText('meta')).toBeInTheDocument();
    });
  });

  it('shows Active chip for selected model', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await waitFor(() => {
      expect(screen.getByText('Active')).toBeInTheDocument();
    });
  });

  it('calls switchModel when a different model is selected', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const llamaOption = screen.getByRole('option', { name: /llama-3/i });
    fireEvent.click(llamaOption);

    await waitFor(() => {
      expect(mockUpdateBackendSettings).toHaveBeenCalledWith({ selectedModel: 'm3' });
    });
  });

  it('does not collide the custom-model placeholder key with the active model (no duplicate React key warning)', async () => {
    // Real backends return id === name for a model (confirmed against the
    // live app), and `selectedModel` is stored as that same string — so the
    // custom placeholder's buggy `getOptionLabel` fallback (`selectedModel`)
    // collides with the active model's *name*, not its id. Mirror that here
    // (mockModels' id/name intentionally differ elsewhere in this file, so
    // this needs its own override to actually exercise the collision).
    mockStoreState.selectedModel = 'gpt-4';

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<AppBarModelSelector />);
    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    // Exactly one row for the active model — the "custom" placeholder must
    // not spuriously render as / collide with it (getOptionLabel for the
    // placeholder used to fall back to `selectedModel`, giving it the same
    // computed label — and therefore the same React key — as the real
    // gpt-4 option).
    expect(screen.getAllByText('gpt-4')).toHaveLength(1);

    const duplicateKeyWarning = errorSpy.mock.calls.some((call) =>
      String(call[0]).includes('Encountered two children with the same key'),
    );
    expect(duplicateKeyWarning).toBe(false);

    errorSpy.mockRestore();
  });

  it('no-op when selecting the same model', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const gptOption = screen.getByRole('option', { name: /gpt-4/i });
    fireEvent.click(gptOption);

    expect(mockUpdateBackendSettings).not.toHaveBeenCalled();
  });

  it('raises an error toast when switchModel fails', async () => {
    mockUpdateBackendSettings.mockRejectedValue(new Error('Failed to load model'));

    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const llamaOption = screen.getByRole('option', { name: /llama-3/i });
    fireEvent.click(llamaOption);

    await waitFor(() => {
      expect(lastToastMessage()).toBe('Failed to load model');
    });
  });

  it('Autocomplete is disabled during model switch', async () => {
    mockUpdateBackendSettings.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 100)),
    );

    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const llamaOption = screen.getByRole('option', { name: /llama-3/i });
    fireEvent.click(llamaOption);

    await waitFor(() => {
      expect(combobox).toBeDisabled();
    });
  });
});

describe('AppBarModelSelector — connected but empty', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = '';
    mockConnectionState.models = [];
    mockConnectionState.status = 'connected';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'connected', models: [] });
  });

  it('Autocomplete is disabled when connected but no models', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    await waitFor(() => {
      expect(combobox).toBeDisabled();
    });
  });
});

describe('AppBarModelSelector — connecting state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = '';
    mockConnectionState.models = [];
    mockConnectionState.status = 'connecting';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'connecting', models: [] });
  });

  it('Autocomplete is disabled during connecting', () => {
    render(<AppBarModelSelector />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('shows a CircularProgress indicator', () => {
    render(<AppBarModelSelector />);

    // MUI CircularProgress has role="progressbar"
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('does not show the disconnected hint', () => {
    render(<AppBarModelSelector />);

    expect(screen.queryByText('Not connected to the AI backend')).not.toBeInTheDocument();
  });
});

describe('AppBarModelSelector — disconnected state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = '';
    mockConnectionState.models = [];
    mockConnectionState.status = 'disconnected';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'disconnected', models: [] });
    mockUiState.openSettings.mockClear();
  });

  it('Autocomplete is disabled when disconnected', () => {
    render(<AppBarModelSelector />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('shows the "Not connected to the AI backend" hint', () => {
    render(<AppBarModelSelector />);

    expect(screen.getByText('Not connected to the AI backend')).toBeInTheDocument();
  });

  it('shows the "Open Settings" button', () => {
    render(<AppBarModelSelector />);

    expect(screen.getByText('Open Settings')).toBeInTheDocument();
  });

  it('shows the "Retry" button', () => {
    render(<AppBarModelSelector />);

    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('clicking "Open Settings" calls useUiStore.openSettings', async () => {
    render(<AppBarModelSelector />);

    const openSettingsBtn = screen.getByText('Open Settings');
    fireEvent.click(openSettingsBtn);

    expect(mockUiState.openSettings).toHaveBeenCalledTimes(1);
  });

  it('clicking "Retry" calls checkBackendConnection', async () => {
    render(<AppBarModelSelector />);

    const retryBtn = screen.getByText('Retry');
    fireEvent.click(retryBtn);

    expect(mockCheckConnection).toHaveBeenCalledTimes(1);
  });
});

describe('AppBarModelSelector — keyboard navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = 'm1';
    mockConnectionState.models = mockModels;
    mockConnectionState.status = 'connected';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'connected', models: mockConnectionState.models });
  });

  it('opens dropdown with click on focused combobox', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    await userEvent.click(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
  });

  it('selects option with keyboard', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    await userEvent.click(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => {
      expect(mockUpdateBackendSettings).toHaveBeenCalledWith({ selectedModel: 'm2' });
    });
  });

  it('closes dropdown with Escape key', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    await userEvent.click(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    await userEvent.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
  });
});

describe('AppBarModelSelector — refresh & custom model', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = 'm1';
    mockConnectionState.models = mockModels;
    mockConnectionState.status = 'connected';
    mockUpdateBackendSettings.mockResolvedValue(undefined);
    mockCheckConnection.mockResolvedValue({ status: 'connected', models: mockConnectionState.models });
  });

  it('refresh button re-fetches models via checkBackendConnection', async () => {
    render(<AppBarModelSelector />);

    const refresh = screen.getByRole('button', { name: /refresh models/i });
    await userEvent.click(refresh);

    await waitFor(() => {
      expect(mockCheckConnection).toHaveBeenCalledTimes(1);
    });
  });

  it('shows a custom entry and reveals a field when chosen', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const custom = screen.getByRole('option', { name: /custom model/i });
    fireEvent.click(custom);

    expect(screen.getByLabelText('Model name')).toBeInTheDocument();
  });

  it('loads a custom model name via the Load button', async () => {
    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);
    fireEvent.click(screen.getByRole('option', { name: /custom model/i }));

    const field = screen.getByLabelText('Model name') as HTMLInputElement;
    await userEvent.clear(field);
    await userEvent.type(field, 'meta/llama-3.1-405b-instruct');
    await userEvent.click(screen.getByRole('button', { name: /load model/i }));

    await waitFor(() => {
      expect(mockUpdateBackendSettings).toHaveBeenCalledWith(
        { selectedModel: 'meta/llama-3.1-405b-instruct' },
      );
    });
  });

  it('surfaces a custom load failure via a toast', async () => {
    mockUpdateBackendSettings.mockRejectedValue(new Error('Model not found'));

    render(<AppBarModelSelector />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);
    fireEvent.click(screen.getByRole('option', { name: /custom model/i }));

    const field = screen.getByLabelText('Model name') as HTMLInputElement;
    await userEvent.clear(field);
    await userEvent.type(field, 'does-not-exist');
    await userEvent.click(screen.getByRole('button', { name: /load model/i }));

    await waitFor(() => {
      expect(lastToastMessage()).toBe('Model not found');
    });
  });
});

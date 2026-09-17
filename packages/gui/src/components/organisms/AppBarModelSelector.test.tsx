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
  models: mockModels,
  connectionStatus: 'connected' as ConnectionStatus,
  apiKey: '',
  switchModel: vi.fn(),
  checkBackendConnection: vi.fn().mockResolvedValue(undefined),
};

const mockUiState = {
  openSettings: vi.fn(),
};

const mockOnSwitchError = vi.fn();

vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockStoreState as unknown as Record<string, unknown>),
  ),
}));

vi.mock('../../stores/uiStore', () => ({
  useUiStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockUiState as unknown as Record<string, unknown>),
  ),
}));

describe('AppBarModelSelector — connected state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = 'm1';
    mockStoreState.models = mockModels;
    mockStoreState.connectionStatus = 'connected';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
    mockUiState.openSettings.mockClear();
  });

  it('renders enabled Autocomplete with model name populated', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    await waitFor(() => {
      const combobox = screen.getByRole('combobox');
      expect(combobox).toHaveValue('gpt-4');
    });
    expect(screen.getByRole('combobox')).not.toBeDisabled();
  });

  it('shows no hint text when connected', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.queryByText('Not connected to the AI backend')).not.toBeInTheDocument();
    expect(screen.queryByText('Open Settings')).not.toBeInTheDocument();
    expect(screen.queryByText('Retry')).not.toBeInTheDocument();
  });

  it('displays ownedBy chips in dropdown options', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await waitFor(() => {
      expect(screen.getByText('openai')).toBeInTheDocument();
      expect(screen.getByText('anthropic')).toBeInTheDocument();
      expect(screen.getByText('meta')).toBeInTheDocument();
    });
  });

  it('shows Active chip for selected model', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    await waitFor(() => {
      expect(screen.getByText('Active')).toBeInTheDocument();
    });
  });

  it('calls switchModel when a different model is selected', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const llamaOption = screen.getByRole('option', { name: /llama-3/i });
    fireEvent.click(llamaOption);

    await waitFor(() => {
      expect(mockStoreState.switchModel).toHaveBeenCalledWith('m3');
    });
  });

  it('no-op when selecting the same model', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const gptOption = screen.getByRole('option', { name: /gpt-4/i });
    fireEvent.click(gptOption);

    expect(mockStoreState.switchModel).not.toHaveBeenCalled();
  });

  it('calls onSwitchError when switchModel fails', async () => {
    mockStoreState.switchModel.mockRejectedValue(new Error('Failed to load model'));

    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const llamaOption = screen.getByRole('option', { name: /llama-3/i });
    fireEvent.click(llamaOption);

    await waitFor(() => {
      expect(mockOnSwitchError).toHaveBeenCalledWith('Failed to load model');
    });
  });

  it('Autocomplete is disabled during model switch', async () => {
    mockStoreState.switchModel.mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 100)),
    );

    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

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
    mockStoreState.models = [];
    mockStoreState.connectionStatus = 'connected';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
  });

  it('Autocomplete is disabled when connected but no models', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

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
    mockStoreState.models = [];
    mockStoreState.connectionStatus = 'connecting';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
  });

  it('Autocomplete is disabled during connecting', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('shows a CircularProgress indicator', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    // MUI CircularProgress has role="progressbar"
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('does not show the disconnected hint', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.queryByText('Not connected to the AI backend')).not.toBeInTheDocument();
  });
});

describe('AppBarModelSelector — disconnected state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = '';
    mockStoreState.models = [];
    mockStoreState.connectionStatus = 'disconnected';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
    mockUiState.openSettings.mockClear();
  });

  it('Autocomplete is disabled when disconnected', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.getByRole('combobox')).toBeDisabled();
  });

  it('shows the "Not connected to the AI backend" hint', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.getByText('Not connected to the AI backend')).toBeInTheDocument();
  });

  it('shows the "Open Settings" button', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.getByText('Open Settings')).toBeInTheDocument();
  });

  it('shows the "Retry" button', () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    expect(screen.getByText('Retry')).toBeInTheDocument();
  });

  it('clicking "Open Settings" calls useUiStore.openSettings', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const openSettingsBtn = screen.getByText('Open Settings');
    fireEvent.click(openSettingsBtn);

    expect(mockUiState.openSettings).toHaveBeenCalledTimes(1);
  });

  it('clicking "Retry" calls checkBackendConnection', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const retryBtn = screen.getByText('Retry');
    fireEvent.click(retryBtn);

    expect(mockStoreState.checkBackendConnection).toHaveBeenCalledTimes(1);
  });
});

describe('AppBarModelSelector — keyboard navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedModel = 'm1';
    mockStoreState.models = mockModels;
    mockStoreState.connectionStatus = 'connected';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
  });

  it('opens dropdown with click on focused combobox', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    await userEvent.click(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });
  });

  it('selects option with keyboard', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    await userEvent.click(combobox);

    await waitFor(() => {
      expect(screen.getByRole('listbox')).toBeInTheDocument();
    });

    await userEvent.keyboard('{ArrowDown}');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => {
      expect(mockStoreState.switchModel).toHaveBeenCalledWith('m2');
    });
  });

  it('closes dropdown with Escape key', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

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
    mockStoreState.models = mockModels;
    mockStoreState.connectionStatus = 'connected';
    mockStoreState.apiKey = '';
    mockStoreState.switchModel.mockResolvedValue(undefined);
    mockStoreState.checkBackendConnection.mockResolvedValue(undefined);
  });

  it('refresh button re-fetches models via checkBackendConnection', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const refresh = screen.getByRole('button', { name: /refresh models/i });
    await userEvent.click(refresh);

    await waitFor(() => {
      expect(mockStoreState.checkBackendConnection).toHaveBeenCalledTimes(1);
    });
  });

  it('shows a custom entry and reveals a field when chosen', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);

    const custom = screen.getByRole('option', { name: /custom model/i });
    fireEvent.click(custom);

    expect(screen.getByLabelText('Model name')).toBeInTheDocument();
  });

  it('loads a custom model name via the Load button', async () => {
    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);
    fireEvent.click(screen.getByRole('option', { name: /custom model/i }));

    const field = screen.getByLabelText('Model name') as HTMLInputElement;
    await userEvent.clear(field);
    await userEvent.type(field, 'meta/llama-3.1-405b-instruct');
    await userEvent.click(screen.getByRole('button', { name: /load model/i }));

    await waitFor(() => {
      expect(mockStoreState.switchModel).toHaveBeenCalledWith(
        'meta/llama-3.1-405b-instruct',
      );
    });
  });

  it('surfaces a custom load failure via onSwitchError', async () => {
    mockStoreState.switchModel.mockRejectedValue(new Error('Model not found'));

    render(<AppBarModelSelector onSwitchError={mockOnSwitchError} />);

    const combobox = screen.getByRole('combobox');
    fireEvent.mouseDown(combobox);
    fireEvent.click(screen.getByRole('option', { name: /custom model/i }));

    const field = screen.getByLabelText('Model name') as HTMLInputElement;
    await userEvent.clear(field);
    await userEvent.type(field, 'does-not-exist');
    await userEvent.click(screen.getByRole('button', { name: /load model/i }));

    await waitFor(() => {
      expect(mockOnSwitchError).toHaveBeenCalledWith('Model not found');
    });
  });
});

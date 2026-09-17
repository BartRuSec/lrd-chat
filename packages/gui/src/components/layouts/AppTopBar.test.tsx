import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AppTopBar from './AppTopBar';

const mockUiState = {
  sidebarOpen: false,
  settingsOpen: false,
  theme: { mode: 'dark' as 'dark' | 'light', skin: 'midnight' as const },
  toggleSidebar: vi.fn(),
  openSettings: vi.fn(),
  closeSettings: vi.fn(),
  setThemeMode: vi.fn(),
};

vi.mock('../../stores/uiStore', () => ({
  useUiStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockUiState as unknown as Record<string, unknown>),
  ),
}));

const selectorProps: { onSwitchError?: (error: string) => void } = {};

vi.mock('../organisms/AppBarModelSelector', () => ({
  default: (props: { onSwitchError: (error: string) => void }) => {
    selectorProps.onSwitchError = props.onSwitchError;
    return <div data-testid="model-selector">Model Selector</div>;
  },
}));

describe('AppTopBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUiState.settingsOpen = false;
    mockUiState.theme.mode = 'dark';
  });

  it('renders the mobile menu button with the Open chats aria-label and toggles the sidebar', () => {
    render(<AppTopBar onSwitchError={vi.fn()} />);
    const menu = screen.getByRole('button', { name: 'Open chats' });
    expect(menu).toBeInTheDocument();
    fireEvent.click(menu);
    expect(mockUiState.toggleSidebar).toHaveBeenCalled();
  });

  it('shows the Switch to white mode toggle in dark mode and switches to light', () => {
    render(<AppTopBar onSwitchError={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Switch to white mode' });
    fireEvent.click(toggle);
    expect(mockUiState.setThemeMode).toHaveBeenCalledWith('light');
  });

  it('shows the Switch to dark mode toggle in light mode and switches to dark', () => {
    mockUiState.theme.mode = 'light';
    render(<AppTopBar onSwitchError={vi.fn()} />);
    const toggle = screen.getByRole('button', { name: 'Switch to dark mode' });
    fireEvent.click(toggle);
    expect(mockUiState.setThemeMode).toHaveBeenCalledWith('dark');
  });

  it('renders the model selector', () => {
    render(<AppTopBar onSwitchError={vi.fn()} />);
    expect(screen.getByTestId('model-selector')).toBeInTheDocument();
  });

  it('clicking the Settings gear opens settings when closed', () => {
    render(<AppTopBar onSwitchError={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(mockUiState.openSettings).toHaveBeenCalled();
    expect(mockUiState.closeSettings).not.toHaveBeenCalled();
  });

  it('clicking the Settings gear closes settings when open', () => {
    mockUiState.settingsOpen = true;
    render(<AppTopBar onSwitchError={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(mockUiState.closeSettings).toHaveBeenCalled();
    expect(mockUiState.openSettings).not.toHaveBeenCalled();
  });

  it('forwards onSwitchError to the model selector', () => {
    const onSwitchError = vi.fn();
    render(<AppTopBar onSwitchError={onSwitchError} />);
    expect(selectorProps.onSwitchError).toBeDefined();
    selectorProps.onSwitchError?.('boom');
    expect(onSwitchError).toHaveBeenCalledWith('boom');
  });
});

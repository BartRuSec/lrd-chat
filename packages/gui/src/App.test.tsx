import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { setEventsChannel } from './test/eventsChannel';

// ── Mock stores ─────────────────────────────────────────────────────────────
const mockCheckBackendConnection = vi.fn().mockResolvedValue(undefined);
const mockLoadSessions = vi.fn().mockResolvedValue(undefined);
const mockLoadMessages = vi.fn().mockResolvedValue(undefined);

const mockUiState = {
  sidebarOpen: true,
  sidebarWidth: 248,
  setSidebarWidth: vi.fn(),
  settingsOpen: false,
  theme: { mode: 'dark' as const, skin: 'graphite' as const },
  toggleSidebar: vi.fn(),
  openSettings: vi.fn(),
  closeSettings: vi.fn(),
  setTheme: vi.fn(),
  setThemeMode: vi.fn(),
  setThemeSkin: vi.fn(),
  toasts: [] as Array<{ id: string; severity: 'error' | 'success' | 'info' | 'warning'; message: string }>,
  showToast: vi.fn(),
  dismissToast: vi.fn(),
};

const mockSessionState = {
  activeSessionId: null as string | null,
  loadSessions: mockLoadSessions,
  recoverInterruptedGenerations: vi.fn(),
};

const mockChatState = {
  loadMessages: mockLoadMessages,
  turns: new Map(),
  messages: [],
  applyStreamEvent: vi.fn(),
};

const mockSettingsState = {
  apiEndpoint: DEFAULT_API_ENDPOINT,
  apiKey: '',
  settingsLoaded: true,
  selectedModel: '',
  apiType: 'openai' as const,
  models: [],
  connectionStatus: 'disconnected' as const,
  checkBackendConnection: mockCheckBackendConnection,
};

vi.mock('./stores/uiStore', () => ({
  useUiStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector(mockUiState as unknown as Record<string, unknown>),
  ),
}));

vi.mock('./stores/sessionStore', () => ({
  // getState is used directly in App effects
  useSessionStore: Object.assign(
    vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
      selector(mockSessionState as unknown as Record<string, unknown>),
    ),
    { getState: () => mockSessionState },
  ),
}));

vi.mock('./stores/chatStore', () => ({
  useChatStore: Object.assign(
    vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
      selector(mockChatState as unknown as Record<string, unknown>),
    ),
    {
      getState: () => mockChatState,
      setState: vi.fn(),
    },
  ),
}));

vi.mock('./stores/connectionStore', () => ({
  useConnectionStore: Object.assign(
    vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
      selector(mockSettingsState as unknown as Record<string, unknown>),
    ),
    { getState: () => mockSettingsState },
  ),
}));

vi.mock('./hooks/useBackendSettings', () => ({
  useBackendSettings: () => ({
    settings: {
      apiEndpoint: mockSettingsState.apiEndpoint,
      apiKey: mockSettingsState.apiKey,
      apiType: mockSettingsState.apiType,
    },
    loaded: mockSettingsState.settingsLoaded,
  }),
}));

const mockLoadCategories = vi.fn().mockResolvedValue(undefined);

vi.mock('./stores/categoryStore', () => ({
  useCategoryStore: Object.assign(
    vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
      selector({ loadCategories: mockLoadCategories } as unknown as Record<string, unknown>),
    ),
    { getState: () => ({ loadCategories: mockLoadCategories }) },
  ),
}));

vi.mock('./hooks/useAutoResolveIndicators', () => ({
  useAutoResolveIndicators: vi.fn(),
}));

vi.mock('./components/organisms/Sidebar', () => ({
  default: () => <div data-testid="sidebar">Sidebar</div>,
}));

vi.mock('./components/organisms/ChatWindow', () => ({
  default: () => <div data-testid="chat-window">ChatWindow</div>,
}));

vi.mock('./components/organisms/SettingsPanel', () => ({
  default: () => (
    <div data-testid="settings-panel">
      <h6>Settings</h6>
      <input id="api-endpoint" aria-label="API endpoint" />
      <input id="api-key" aria-label="API key" type="password" />
      <button aria-label="Test connection">Test connection</button>
    </div>
  ),
}));

vi.mock('./components/organisms/AppBarModelSelector', () => ({
  default: () => <div data-testid="model-selector">Model Selector</div>,
}));

setEventsChannel({
  getAvailableModels: vi.fn().mockResolvedValue([]),
  onStreamEvent: vi.fn(() => () => {}),
});

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCheckBackendConnection.mockResolvedValue(undefined);
    mockUiState.settingsOpen = false;
    mockUiState.openSettings.mockClear();
    mockUiState.closeSettings.mockClear();
    mockSettingsState.apiEndpoint = DEFAULT_API_ENDPOINT;
    mockSettingsState.apiKey = '';
    mockSettingsState.settingsLoaded = true;
    mockCheckBackendConnection.mockClear();
    mockUiState.toasts = [];
  });

  it('renders no toast surface while the queue is empty', async () => {
    const App = (await import('./App')).default;
    render(<App />);
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('renders the single ToastHost for whatever is queued', async () => {
    mockUiState.toasts = [{ id: 't1', severity: 'error', message: 'Error 401: Authentication failed. Check your API key.' }];
    const App = (await import('./App')).default;
    render(<App />);
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveTextContent('Error 401: Authentication failed. Check your API key.');
  });

  it('renders a Settings IconButton in the AppBar', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    const settingsIcon = screen.getByRole('button', { name: 'Settings' });
    expect(settingsIcon).toBeInTheDocument();
  });

  it('renders the top-bar controls (model selector, theme toggle, settings)', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    expect(screen.getByTestId('model-selector')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to white mode' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('renders the session list as a left column preceding the chat window in DOM order', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    const sidebar = screen.getByTestId('sidebar');
    const chatWindow = screen.getByTestId('chat-window');
    expect(sidebar).toBeInTheDocument();
    expect(chatWindow).toBeInTheDocument();
    expect(sidebar.compareDocumentPosition(chatWindow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('clicking the Settings icon calls openSettings', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    const settingsIcon = screen.getByRole('button', { name: 'Settings' });
    fireEvent.click(settingsIcon);

    expect(mockUiState.openSettings).toHaveBeenCalled();
  });

  it('toggles between dark and white modes from the AppBar', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    fireEvent.click(screen.getByRole('button', { name: 'Switch to white mode' }));

    expect(mockUiState.setThemeMode).toHaveBeenCalledWith('light');
  });

  it('Dialog renders the SettingsPanel when settingsOpen is true', async () => {
    // Set the mock state BEFORE render so the component sees it on first paint
    mockUiState.settingsOpen = true;
    const App = (await import('./App')).default;
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('settings-panel')).toBeInTheDocument();
    });
  });

  it('on mount, checkBackendConnection is invoked (auto-attempt)', async () => {
    const App = (await import('./App')).default;
    render(<App />);

    await waitFor(() => {
      expect(mockCheckBackendConnection).toHaveBeenCalled();
    });
  });

  it('does not probe the backend before the settings have loaded', async () => {
    // Prevents a spurious unauthenticated ai:getModels call (401) firing
    // with an empty apiKey while the main-process settings load is still in flight.
    mockSettingsState.settingsLoaded = false;
    const App = (await import('./App')).default;
    render(<App />);

    expect(mockCheckBackendConnection).not.toHaveBeenCalled();
  });

  it('clicking Settings while open calls closeSettings', async () => {
    mockUiState.settingsOpen = true;
    const App = (await import('./App')).default;
    render(<App />);

    // Wait for the dialog to render
    await waitFor(() => {
      expect(screen.getByTestId('settings-panel')).toBeInTheDocument();
    });

    // Click the icon while open → toggle should call closeSettings.
    // Use querySelector to avoid a11y-tree conflicts with the open Dialog.
    const settingsIcon = document.querySelector('button[aria-label="Settings"]') as HTMLButtonElement;
    expect(settingsIcon).toBeTruthy();
    fireEvent.click(settingsIcon);

    expect(mockUiState.closeSettings).toHaveBeenCalled();
  });

  it('Dialog does not render SettingsPanel when settingsOpen is false', async () => {
    // Default state: settingsOpen = false
    const App = (await import('./App')).default;
    render(<App />);

    // The settings panel should NOT be in the DOM
    expect(screen.queryByTestId('settings-panel')).toBeNull();
  });

  it('sizes the sidebar column from the store and shows the resize handle when open', async () => {
    mockUiState.sidebarWidth = 320;
    const App = (await import('./App')).default;
    render(<App />);

    expect(screen.getByTestId('sidebar-column')).toHaveStyle({ width: '320px' });
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument();
  });

  it('hides the resize handle when the sidebar is collapsed', async () => {
    mockUiState.sidebarOpen = false;
    const App = (await import('./App')).default;
    render(<App />);

    expect(screen.queryByTestId('sidebar-resize-handle')).not.toBeInTheDocument();
  });
});

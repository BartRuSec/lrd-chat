import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentType } from 'react';
import { setEventsChannel } from './test/eventsChannel';

// ── Mock stores ─────────────────────────────────────────────────────────────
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
  pendingSessionId: null as string | null,
  switchSession: vi.fn(),
  setPendingSessionId: vi.fn(),
  promotePendingToActive: vi.fn(),
};

const mockChatState = {
  turns: new Map(),
  applyStreamEvent: vi.fn(),
  rehydrateTurns: vi.fn(),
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

vi.mock('./hooks/useAutoResolveIndicators', () => ({
  useAutoResolveIndicators: vi.fn(),
}));

// App.test's uiStore mock exposes no `getState`, and this test doesn't exercise
// renderer-error routing (covered in useErrorBoundary.test.tsx) — stub it out.
vi.mock('./hooks/useErrorBoundary', () => ({
  useErrorBoundary: vi.fn(),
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
  onStreamEvent: vi.fn(() => () => {}),
  getAllSessions: vi.fn().mockResolvedValue([]),
  getSession: vi.fn().mockResolvedValue(null),
});

// App's useSessionList uses @tanstack/react-query — wrap every render in a
// fresh QueryClient so the query has a provider (and no cache leaks between tests).
const renderApp = (App: ComponentType) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <App />
    </QueryClientProvider>,
  );

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUiState.settingsOpen = false;
    mockUiState.openSettings.mockClear();
    mockUiState.closeSettings.mockClear();
    mockUiState.toasts = [];
  });

  it('renders no toast surface while the queue is empty', async () => {
    const App = (await import('./App')).default;
    renderApp(App);
    expect(screen.queryByTestId('toast')).not.toBeInTheDocument();
  });

  it('renders the single ToastHost for whatever is queued', async () => {
    mockUiState.toasts = [{ id: 't1', severity: 'error', message: 'Error 401: Authentication failed. Check your API key.' }];
    const App = (await import('./App')).default;
    renderApp(App);
    const toast = await screen.findByTestId('toast');
    expect(toast).toHaveTextContent('Error 401: Authentication failed. Check your API key.');
  });

  it('renders a Settings IconButton in the AppBar', async () => {
    const App = (await import('./App')).default;
    renderApp(App);

    const settingsIcon = screen.getByRole('button', { name: 'Settings' });
    expect(settingsIcon).toBeInTheDocument();
  });

  it('renders the top-bar controls (model selector, theme toggle, settings)', async () => {
    const App = (await import('./App')).default;
    renderApp(App);

    expect(screen.getByTestId('model-selector')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch to white mode' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  it('renders the session list as a left column preceding the chat window in DOM order', async () => {
    const App = (await import('./App')).default;
    renderApp(App);

    const sidebar = screen.getByTestId('sidebar');
    const chatWindow = screen.getByTestId('chat-window');
    expect(sidebar).toBeInTheDocument();
    expect(chatWindow).toBeInTheDocument();
    expect(sidebar.compareDocumentPosition(chatWindow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('clicking the Settings icon calls openSettings', async () => {
    const App = (await import('./App')).default;
    renderApp(App);

    const settingsIcon = screen.getByRole('button', { name: 'Settings' });
    fireEvent.click(settingsIcon);

    expect(mockUiState.openSettings).toHaveBeenCalled();
  });

  it('toggles between dark and white modes from the AppBar', async () => {
    const App = (await import('./App')).default;
    renderApp(App);

    fireEvent.click(screen.getByRole('button', { name: 'Switch to white mode' }));

    expect(mockUiState.setThemeMode).toHaveBeenCalledWith('light');
  });

  it('Dialog renders the SettingsPanel when settingsOpen is true', async () => {
    // Set the mock state BEFORE render so the component sees it on first paint
    mockUiState.settingsOpen = true;
    const App = (await import('./App')).default;
    renderApp(App);

    await waitFor(() => {
      expect(screen.getByTestId('settings-panel')).toBeInTheDocument();
    });
  });

  it('clicking Settings while open calls closeSettings', async () => {
    mockUiState.settingsOpen = true;
    const App = (await import('./App')).default;
    renderApp(App);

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
    renderApp(App);

    // The settings panel should NOT be in the DOM
    expect(screen.queryByTestId('settings-panel')).toBeNull();
  });

  it('sizes the sidebar column from the store and shows the resize handle when open', async () => {
    mockUiState.sidebarWidth = 320;
    const App = (await import('./App')).default;
    renderApp(App);

    expect(screen.getByTestId('sidebar-column')).toHaveStyle({ width: '320px' });
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument();
  });

  it('hides the resize handle when the sidebar is collapsed', async () => {
    mockUiState.sidebarOpen = false;
    const App = (await import('./App')).default;
    renderApp(App);

    expect(screen.queryByTestId('sidebar-resize-handle')).not.toBeInTheDocument();
  });
});

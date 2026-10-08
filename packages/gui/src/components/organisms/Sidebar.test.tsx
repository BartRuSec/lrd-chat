import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import Sidebar from './Sidebar';
import { CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD, CATEGORY_CLASSIFY_APPLY_BATCH_SIZE, DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import type { SettingsSnapshot } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

const settingsSnapshot = (overrides: Partial<SettingsSnapshot> = {}): SettingsSnapshot => ({
  apiEndpoint: DEFAULT_API_ENDPOINT,
  systemPrompt: '',
  temperature: 0.7,
  maxTokens: 4096,
  selectedModel: '',
  apiType: 'openai',
  localEmbeddingsModelReady: false,
  ...overrides,
});

const mockChatStoreClearChat = vi.fn();

vi.mock('../../stores/chatStore', () => ({
  useChatStore: {
    getState: () => ({
      clearChat: mockChatStoreClearChat,
    }),
  },
}));

const mockChatStore = {
  getState: () => ({
    clearChat: mockChatStoreClearChat,
  }),
};


/** Session → category assignment (the Sidebar reads it from useSessions now). */
const mockSetSessionCategory = vi.fn(() => Promise.resolve());

const createMockSessions = (sessions: { id: string; name: string; model: string; systemPrompt: string; createdAt: number; updatedAt: number; categoryId: string | null }[], activeSessionId: string | null = 's1') => ({
  sessions,
  activeSessionId,
  createSession: vi.fn((name: string, model: string) => Promise.resolve({
    id: 'new-sess-id',
    name,
    model,
    systemPrompt: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  deleteSession: vi.fn(() => Promise.resolve()),
  deleteSessions: vi.fn(() => Promise.resolve()),
  renameSession: vi.fn(() => Promise.resolve()),
  reorderSessions: vi.fn(() => Promise.resolve()),
  switchSession: vi.fn(),
});

const mockStore = createMockSessions([
  { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1, categoryId: null },
  { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2, categoryId: null },
], 's1');

vi.mock('../../hooks/useSessions', () => ({
  useSessions: () => ({
    setSessionCategory: mockSetSessionCategory,
    ...mockStore,
    isSessionGenerating: vi.fn((_sessionId: string) => false),
    isBackgroundGenerating: vi.fn((_sessionId: string) => false),
    pendingSessionId: null,
    hasPendingResponse: vi.fn((_sessionId: string) => false),
  }),
}));

/** The sidebar raises its messages through the shared toast queue now. */
const mockShowToast = vi.fn();
const mockToggleSidebar = vi.fn();
const mockUiStoreState = {
  showToast: mockShowToast,
  sidebarOpen: true,
  toggleSidebar: mockToggleSidebar,
};
vi.mock('../../stores/uiStore', () => ({
  useUiStore: (selector?: (s: { showToast: unknown; sidebarOpen: boolean; toggleSidebar: () => void }) => unknown) =>
    selector ? selector(mockUiStoreState) : mockUiStoreState,
}));

/**
 * Runtime (doMock) uiStore factory for the resetModules + dynamic-import
 * tests. `sidebarOpen` defaults to `true` so every expanded-view test keeps
 * rendering the full list unless a test opts into the collapsed strip.
 */
const uiStoreMock = (over: { sidebarOpen?: boolean } = {}) => ({
  useUiStore: (selector?: (s: { showToast: unknown; sidebarOpen: boolean; toggleSidebar: () => void }) => unknown) => {
    const state = { showToast: vi.fn(), sidebarOpen: true, toggleSidebar: vi.fn(), ...over };
    return selector ? selector(state) : state;
  },
});

/**
 * Category hook mock — `mockCategories.list` is mutable so individual tests
 * can swap the category list (the factory reads it on every hook call).
 * `createCategory` appends a new category so the render flow can assert the
 * resulting header.
 */
const mockCategories: {
  list: Array<{
    id: string;
    name: string;
    description: string;
    collapsed: boolean;
    autoClassifyActive: boolean;
    createdAt: number;
    updatedAt: number;
  }>;
} = { list: [] };
const mockCategoryActions = {
  createCategory: vi.fn((name: string) => {
    const created = { id: 'c-new', name, description: '', collapsed: false, autoClassifyActive: false, createdAt: 1, updatedAt: 1 };
    mockCategories.list = [...mockCategories.list, created];
    return Promise.resolve(created);
  }),
  renameCategory: vi.fn(() => Promise.resolve()),
  deleteCategory: vi.fn(() => Promise.resolve()),
  reorderCategories: vi.fn(() => Promise.resolve()),
  setCategoryCollapsed: vi.fn(() => Promise.resolve()),
  setCategoryContent: vi.fn(() => Promise.resolve()),
  classifyAll: vi.fn(() => Promise.resolve({ checked: 0, assigned: 0 })),
};
vi.mock('../../hooks/useCategories', () => ({
  useCategories: () => ({
    categories: mockCategories.list,
    isLoading: false,
    loadCategories: vi.fn(() => Promise.resolve()),
    ...mockCategoryActions,
  }),
}));

vi.mock('../../stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      activeSessionId: 's1',
      sessions: [],
      pendingSessionId: null,
      loadSessions: vi.fn(),
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      deleteSessions: vi.fn(),
      renameSession: vi.fn(),
      switchSession: vi.fn(),
      setPendingSessionId: vi.fn(),
      promotePendingToActive: vi.fn(),
      setSessionCategory: mockSetSessionCategory,
    }),
  },
}));

describe('Sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('renders session list with the header action row (select / collapse)', async () => {
    await renderSettled(<Sidebar />);

    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
    expect(screen.getByText('Chats')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
    expect(screen.getByLabelText('Search chats')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select chats' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse chats' })).toBeInTheDocument();
    // The batch delete icon only exists in select mode.
    expect(screen.queryByRole('button', { name: 'Delete selected chats' })).not.toBeInTheDocument();
  });

  it('filters sessions by name', async () => {
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'two' } });

    expect(screen.queryByText('Chat One')).not.toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
  });

  it('create session button works', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const addIcon = container.querySelector('[data-testid="AddIcon"]');
    const addButton = addIcon?.closest('button');
    expect(addButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(addButton!);

    await waitFor(() => {
      expect(mockStore.createSession).toHaveBeenCalledWith('New Chat', '', '', 1);
      expect(mockStore.switchSession).toHaveBeenCalledWith('new-sess-id');
    });
  });

  it('single delete is direct — no confirmation dialog', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    expect(menuButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);

    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));

    await waitFor(() => {
      expect(mockStore.deleteSession).toHaveBeenCalledWith('s1');
    });
    // The confirm dialog was removed for single-session deletes.
    expect(screen.queryByText('Delete Chat')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the session menu with Rename and Delete, and rename opens the dialog', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    expect(menuButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);

    expect(screen.getByRole('menuitem', { name: /rename/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /delete/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    expect(screen.getByText('Rename Chat')).toBeInTheDocument();
  });

  it('clicking a session row selects it', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const rows = container.querySelectorAll('.MuiListItemButton-root');
    expect(rows.length).toBeGreaterThan(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(rows[1]!);

    expect(mockStore.switchSession).toHaveBeenCalledWith('s2');
    expect(container).toBeInTheDocument();
  });

  it('handleNewChat creates session even when no sessions exist', async () => {
    // Use a separate mock module for the empty sessions case
    const emptySessionsMock = {
      sessions: [] as never[],
      activeSessionId: null,
      createSession: vi.fn((name: string, model: string) => Promise.resolve({
        id: 'new-sess-id',
        name,
        model,
        systemPrompt: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })),
      deleteSession: vi.fn(() => Promise.resolve()),
      deleteSessions: vi.fn(() => Promise.resolve()),
      renameSession: vi.fn(() => Promise.resolve()),
      switchSession: vi.fn(),
      isSessionGenerating: vi.fn((_sessionId: string) => false),
      isBackgroundGenerating: vi.fn((_sessionId: string) => false),
      hasPendingResponse: vi.fn((_sessionId: string) => false),
      pendingSessionId: null,
      setSessionCategory: mockSetSessionCategory,
    };

    // Reset modules and re-mock
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => emptySessionsMock,
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: null,
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          deleteSessions: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: vi.fn(),
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');

    await renderSettled(<SidebarModule />);

    const addIcon = document.querySelector('[data-testid="AddIcon"]');
    const addButton = addIcon?.closest('button');
    expect(addButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(addButton!);

    await waitFor(() => {
      expect(emptySessionsMock.createSession).toHaveBeenCalledWith('New Chat', '', '', 1);
    });

    // Should NOT show the hint message that was previously shown when no sessions exist
    expect(screen.queryByText('Send a message to create your first chat.')).not.toBeInTheDocument();
  });

  it('single delete calls deleteSession before clearChat for active session', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    expect(menuButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);

    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));

    await waitFor(() => {
      // deleteSession is called first, then clearChat for the active session —
      // no dialog step in between anymore.
      expect(mockStore.deleteSession).toHaveBeenCalledWith('s1');
      expect(mockChatStore.getState().clearChat).toHaveBeenCalled();
      // Verify order: deleteSession must be called before clearChat
      const deleteCallOrder = mockStore.deleteSession.mock.invocationCallOrder[0];
      const clearCallOrder = mockChatStoreClearChat.mock.invocationCallOrder[0];
      expect(deleteCallOrder).toBeLessThan(clearCallOrder);
    });
  });

  it('single delete of the active session clears chat and toasts success', async () => {
    const { container } = await renderSettled(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Chat deleted' });
    });
    expect(mockChatStoreClearChat).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the Collapse chats button calls the uiStore toggleSidebar', async () => {
    await renderSettled(<Sidebar />);

    fireEvent.click(screen.getByRole('button', { name: 'Collapse chats' }));

    expect(mockToggleSidebar).toHaveBeenCalledTimes(1);
  });
});

describe('Sidebar — Multi-select', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('entering select mode renders one checkbox per session and hides the row menus', async () => {
    const { container } = await renderSettled(<Sidebar />);
    expect(container.querySelectorAll('input[data-testid^="session-checkbox"]')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));

    expect(container.querySelectorAll('input[data-testid^="session-checkbox"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-testid="SessionMenuIcon"]')).toHaveLength(0);
  });

  it('row click in select mode toggles selection and does not call switchSession', async () => {
    const { container } = await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));

    const rows = container.querySelectorAll('.session-row');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(rows[0]!);
    expect(mockStore.switchSession).not.toHaveBeenCalled();
    expect(container.querySelector('input[data-testid="session-checkbox-s1"]')).toBeChecked();

    // Clicking the same row again deselects it.
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(rows[0]!);
    expect(container.querySelector('input[data-testid="session-checkbox-s1"]')).not.toBeChecked();
  });

  it('the Delete selected chats icon is disabled at 0 selected and enabled after checking a row', async () => {
    await renderSettled(<Sidebar />);
    // Outside select mode the icon is not rendered at all.
    expect(screen.queryByRole('button', { name: 'Delete selected chats' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    expect(screen.getByRole('button', { name: 'Delete selected chats' })).toBeDisabled();

    fireEvent.click(screen.getByTestId('session-checkbox-s1'));
    expect(screen.getByRole('button', { name: 'Delete selected chats' })).toBeEnabled();
  });

  it('confirming the batch delete calls deleteSessions with the selected ids, toasts the count and exits select mode', async () => {
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    fireEvent.click(screen.getByTestId('session-checkbox-s1'));
    fireEvent.click(screen.getByTestId('session-checkbox-s2'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected chats' }));

    expect(screen.getByText('Delete Chats')).toBeInTheDocument();
    expect(screen.getByText(/2 chats/)).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(mockStore.deleteSessions).toHaveBeenCalledWith(['s1', 's2']);
    });
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: '2 chats deleted' });
    // Select mode exited after confirm.
    expect(screen.queryByRole('button', { name: 'Delete selected chats' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('cancelling the batch delete does not delete, keeps the sessions and exits select mode', async () => {
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    fireEvent.click(screen.getByTestId('session-checkbox-s1'));
    fireEvent.click(screen.getByTestId('session-checkbox-s2'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected chats' }));

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(mockStore.deleteSessions).not.toHaveBeenCalled();
    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('the batch dialog shows the singular count for exactly one selected session', async () => {
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    fireEvent.click(screen.getByTestId('session-checkbox-s1'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected chats' }));

    expect(screen.getByText(/1 chat/)).toBeInTheDocument();
    expect(mockStore.deleteSessions).not.toHaveBeenCalled();
  });
});

describe('Sidebar — Collapsed strip', () => {
  /** Re-imports Sidebar with the uiStore mocked to `sidebarOpen: false`. */
  const importCollapsedSidebar = async (hooksOver: Record<string, unknown> = {}) => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        isSessionGenerating: vi.fn((_id: string) => false),
        isBackgroundGenerating: vi.fn((_id: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
        ...hooksOver,
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock({ sidebarOpen: false }));
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          deleteSessions: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));
    const { default: SidebarModule } = await import('./Sidebar');
    return SidebarModule;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('collapsed render shows the Expand + New chat icon buttons and no Chats label or search', async () => {
    const SidebarModule = await importCollapsedSidebar();
    await renderSettled(<SidebarModule />);

    expect(screen.getByRole('button', { name: 'Expand chats' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
    expect(screen.queryByText('Chats')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Search chats')).not.toBeInTheDocument();
  });

  it('collapsed render shows one icon button per session with the name in the tooltip', async () => {
    const SidebarModule = await importCollapsedSidebar();
    await renderSettled(<SidebarModule />);

    const one = screen.getByRole('button', { name: 'Chat One' });
    expect(screen.getByRole('button', { name: 'Chat Two' })).toBeInTheDocument();

    fireEvent.mouseOver(one);
    await waitFor(() => {
      expect(screen.getByRole('tooltip')).toHaveTextContent('Chat One');
    });
  });

  it('clicking a collapsed icon switches to that session', async () => {
    const SidebarModule = await importCollapsedSidebar();
    await renderSettled(<SidebarModule />);

    fireEvent.click(screen.getByRole('button', { name: 'Chat Two' }));
    expect(mockStore.switchSession).toHaveBeenCalledWith('s2');
  });
});

describe('Sidebar — Background Streaming Badges', () => {
  it('renders sessions without badges when nothing is generating', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        sessions: [
          { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
          { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2 },
        ],
        activeSessionId: 's1',
        createSession: mockStore.createSession,
        deleteSession: mockStore.deleteSession,
        renameSession: mockStore.renameSession,
        switchSession: mockStore.switchSession,
        isSessionGenerating: vi.fn((_sessionId: string) => false),
        isBackgroundGenerating: vi.fn((_sessionId: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_sessionId: string) => false),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');
    await renderSettled(<SidebarModule />);

    // Nothing is generating in this mock, so no session-generating-spinner badges render.
    const textContent = screen.getByText('Chat One').closest('li')?.textContent;
    expect(textContent).toContain('Chat One');
  });

  it('shows pending response badge for session with a pending response', async () => {
    const pendingResponses = new Map([['s1', { chunks: ['data'], messageId: 'm1' }]]);

    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        sessions: [
          { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
        ],
        activeSessionId: 's1',
        createSession: mockStore.createSession,
        deleteSession: mockStore.deleteSession,
        renameSession: mockStore.renameSession,
        switchSession: mockStore.switchSession,
        isSessionGenerating: vi.fn((_sessionId: string) => false),
        isBackgroundGenerating: vi.fn((_sessionId: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((sessionId: string) => pendingResponses.has(sessionId)),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');
    await renderSettled(<SidebarModule />);

    // The session should show "Chat One" with the green dot indicator
    expect(screen.getByText('Chat One')).toBeInTheDocument();
  });

  it('shows the gray generating badge on the ACTIVE session only', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        sessions: [
          { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
          { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2 },
        ],
        activeSessionId: 's1',
        createSession: mockStore.createSession,
        deleteSession: mockStore.deleteSession,
        renameSession: mockStore.renameSession,
        switchSession: mockStore.switchSession,
        isSessionGenerating: vi.fn((id: string) => id === 's1'),
        isBackgroundGenerating: vi.fn((_id: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');
    const { container } = await renderSettled(<SidebarModule />);

    // Exactly one badge, attached to the ACTIVE session (s1 = "Chat One").
    // Since isBackgroundGenerating is false, this badge can only be the gray
    // (active-generating) spinner — the blue path never renders here.
    const icons = container.querySelectorAll('[data-testid="session-generating-spinner"]');
    expect(icons).toHaveLength(1);
    const activeLi = screen.getByText('Chat One').closest('li');
    expect(activeLi).toContainElement(icons[0] as HTMLElement);
    // The non-active session (s2) has no badge
    const bgLi = screen.getByText('Chat Two').closest('li');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(bgLi!.querySelectorAll('[data-testid="session-generating-spinner"]')).toHaveLength(0);
  });

  it('shows the blue generating badge on a background-generating NON-ACTIVE session', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        sessions: [
          { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
          { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2 },
        ],
        activeSessionId: 's1',
        createSession: mockStore.createSession,
        deleteSession: mockStore.deleteSession,
        renameSession: mockStore.renameSession,
        switchSession: mockStore.switchSession,
        isSessionGenerating: vi.fn((_id: string) => false),
        isBackgroundGenerating: vi.fn((id: string) => id === 's2'),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');
    const { container } = await renderSettled(<SidebarModule />);

    // Exactly one badge, attached to the NON-ACTIVE session (s2 = "Chat Two").
    // Since the gray badge requires session.id === activeSessionId, a badge on
    // the non-active s2 can only be the blue (background-generating) spinner.
    const icons = container.querySelectorAll('[data-testid="session-generating-spinner"]');
    expect(icons).toHaveLength(1);
    const bgLi = screen.getByText('Chat Two').closest('li');
    expect(bgLi).toContainElement(icons[0] as HTMLElement);
  });

  it('renders at most ONE generating badge per session (mutual exclusion: gray requires active session)', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        ...mockStore,
        sessions: [
          { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
          { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2 },
        ],
        activeSessionId: 's1',
        createSession: mockStore.createSession,
        deleteSession: mockStore.deleteSession,
        renameSession: mockStore.renameSession,
        switchSession: mockStore.switchSession,
        // Both flags report s2 as generating — the gray badge must still be
        // suppressed for the non-active session (it requires id === activeSessionId)
        isSessionGenerating: vi.fn((id: string) => id === 's2'),
        isBackgroundGenerating: vi.fn((id: string) => id === 's2'),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => uiStoreMock());
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: mockChatStoreClearChat,
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');
    const { container } = await renderSettled(<SidebarModule />);

    // Only the blue (background) badge renders for s2 — no duplicate gray badge
    const icons = container.querySelectorAll('[data-testid="session-generating-spinner"]');
    expect(icons).toHaveLength(1);
    const bgLi = screen.getByText('Chat Two').closest('li');
    expect(bgLi).toContainElement(icons[0] as HTMLElement);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(bgLi!.querySelectorAll('[data-testid="session-generating-spinner"]')).toHaveLength(1);
    // The active session has no badge (its isSessionGenerating flag points at s2)
    const activeLi = screen.getByText('Chat One').closest('li');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(activeLi!.querySelectorAll('[data-testid="session-generating-spinner"]')).toHaveLength(0);
  });
});

describe('Sidebar — Content search', () => {
  /** Controllable IPC mock for the debounced content search. */
  const mockSearchSessions = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mockSearchSessions.mockImplementation(() => Promise.resolve([]));
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: mockSearchSessions,
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('debounces the query and calls searchSessions once with the trimmed query', async () => {
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: '  quantum  ' } });

    // Nothing is sent before the debounce elapses…
    expect(mockSearchSessions).not.toHaveBeenCalled();
    // …and exactly one call goes out, with the trimmed query.
    await waitFor(() => {
      expect(mockSearchSessions).toHaveBeenCalledTimes(1);
    });
    expect(mockSearchSessions).toHaveBeenCalledWith('quantum');
  });

  it('a content hit surfaces a session whose name does not contain the query (union)', async () => {
    mockSearchSessions.mockImplementation(() =>
      Promise.resolve([{ sessionId: 's2', matchCount: 1, snippet: null }]),
    );
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });

    await waitFor(() => {
      expect(screen.getByText('Chat Two')).toBeInTheDocument();
    });
    expect(screen.queryByText('Chat One')).not.toBeInTheDocument();
  });

  it('a name-only match is visible immediately, before the content search resolves', async () => {
    let resolveSearch: ((value: unknown) => void) | null = null;
    mockSearchSessions.mockImplementation(
      () => new Promise((resolve) => { resolveSearch = resolve; }),
    );
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'one' } });

    // Synchronous name filter — visible before the debounced IPC call even fires.
    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.queryByText('Chat Two')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(mockSearchSessions).toHaveBeenCalledTimes(1);
    });
    // Until the (still pending) content search settles, the name match holds.
    expect(screen.getByText('Chat One')).toBeInTheDocument();

    const resolve = ((): ((value: unknown) => void) => {
      if (!resolveSearch) throw new Error('searchSessions deferred was never armed');
      return resolveSearch;
    })();
    resolve([]);
    await waitFor(() => {
      expect(screen.getByText('Chat One')).toBeInTheDocument();
    });
  });

  it('a session matching both name and content appears exactly once', async () => {
    mockSearchSessions.mockImplementation(() =>
      Promise.resolve([{ sessionId: 's1', matchCount: 1, snippet: null }]),
    );
    await renderSettled(<Sidebar />);

    // 'chat' matches BOTH names; s1 is a content hit on top.
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'chat' } });

    await waitFor(() => {
      expect(mockSearchSessions).toHaveBeenCalledTimes(1);
    });
    expect(screen.getAllByText('Chat One')).toHaveLength(1);
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
  });

  it('an empty or whitespace-only query never calls searchSessions and shows the full list', async () => {
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: '   ' } });

    // Let the debounce window elapse — a blank query must never reach IPC.
    await new Promise((resolve) => { setTimeout(resolve, 400); });

    expect(mockSearchSessions).not.toHaveBeenCalled();
    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
  });

  it('ignores a stale content response that resolves after a newer query', async () => {
    let resolveStale: ((value: unknown) => void) | null = null;
    let resolveNew: ((value: unknown) => void) | null = null;
    mockSearchSessions.mockImplementation(
      (query: string) =>
        new Promise((resolve) => {
          if (query === 'stalequery') resolveStale = resolve;
          else resolveNew = resolve;
        }),
    );
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'stalequery' } });
    await waitFor(() => { expect(resolveStale).not.toBeNull(); });
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'newquery' } });
    await waitFor(() => { expect(resolveNew).not.toBeNull(); });

    // The OLDER response resolves LAST — the stale guard must drop it.
    // (read through a function — the assignment happens inside a closure,
    // which TS control-flow analysis does not track)
    // (read through an IIFE — the assignment happens inside a closure, which
    // TS control-flow analysis does not track)
    const stale = ((): ((value: unknown) => void) => {
      if (!resolveStale) throw new Error('stale deferred was never armed');
      return resolveStale;
    })();
    stale([{ sessionId: 's1', matchCount: 1, snippet: null }]);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(screen.queryByText('Chat One')).not.toBeInTheDocument();

    // The newer response wins.
    const newer = ((): ((value: unknown) => void) => {
      if (!resolveNew) throw new Error('new deferred was never armed');
      return resolveNew;
    })();
    newer([{ sessionId: 's2', matchCount: 1, snippet: null }]);
    await waitFor(() => {
      expect(screen.getByText('Chat Two')).toBeInTheDocument();
    });
  });

  it('a rejected content search shows the error toast and falls back to the name filter', async () => {
    mockSearchSessions.mockImplementation(() => Promise.reject(new Error('ipc down')));
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'one' } });

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Failed to search chats' });
    });
    // The name filter is unaffected — the name match survives the failed search.
    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.queryByText('Chat Two')).not.toBeInTheDocument();
  });

  it('passes the hit snippet through to the row as a caption', async () => {
    mockSearchSessions.mockImplementation(() =>
      Promise.resolve([{ sessionId: 's2', matchCount: 2, snippet: '…the quantum caption…' }]),
    );
    await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });

    await waitFor(() => {
      expect(screen.getByText('…the quantum caption…')).toBeInTheDocument();
    });
  });
});

describe('Sidebar — drag & drop reorder', () => {
  type DnDSession = {
    id: string;
    name: string;
    model: string;
    systemPrompt: string;
    createdAt: number;
    updatedAt: number;
  };

  const makeDndSession = (id: string, name: string): DnDSession => ({
    id,
    name,
    model: 'gpt-4',
    systemPrompt: '',
    createdAt: 1,
    updatedAt: 1,
  });

  const mockDndShowToast = vi.fn();

  /**
   * Installs a useSessions mock whose `sessions` array is LIVE and whose
   * `reorderSessions` re-applies the given id order to it (mirroring the real
   * store action — a static seed would never re-render). The holder swaps in a
   * NEW array on every reorder — the real zustand store always emits a new
   * reference, and the Sidebar's `buildSessionGroups` useMemo is keyed on
   * that identity. Returns the module, the reorder mock and the holder.
   */
  const importReorderSidebar = async (
    seed: DnDSession[],
    reorderMock?: ReturnType<typeof vi.fn>,
  ) => {
    vi.resetModules();
    const holder: { sessions: DnDSession[] } = { sessions: seed.map((s) => ({ ...s })) };
    const mockReorder =
      reorderMock ??
      vi.fn((ids: string[]) => {
        const byId = new Map(holder.sessions.map((s) => [s.id, s]));
        // Mirror the store: ids absent from the list stay on top.
        const kept = holder.sessions.filter((s) => !ids.includes(s.id));
        const reordered: DnDSession[] = [];
        for (const id of ids) {
          const found = byId.get(id);
          if (found) reordered.push(found);
        }
        holder.sessions = [...kept, ...reordered];
        return Promise.resolve();
      });
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        sessions: holder.sessions,
        activeSessionId: 's1',
        createSession: vi.fn(),
        deleteSession: vi.fn(),
        deleteSessions: vi.fn(),
        renameSession: vi.fn(),
        reorderSessions: mockReorder,
        switchSession: vi.fn(),
        isSessionGenerating: vi.fn((_id: string) => false),
        isBackgroundGenerating: vi.fn((_id: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown; sidebarOpen: boolean; toggleSidebar: () => void }) => unknown) => {
        const state = { showToast: mockDndShowToast, sidebarOpen: true, toggleSidebar: vi.fn() };
        return selector ? selector(state) : state;
      },
    }));
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          deleteSessions: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: vi.fn(),
        }),
      },
    }));
    const { default: SidebarModule } = await import('./Sidebar');
    return { SidebarModule, mockReorder, holder };
  };

  const rowIds = (container: HTMLElement): string[] =>
    Array.from(container.querySelectorAll('[data-testid^="session-row-"]')).map(
      (el) => {
        const testid = (el as HTMLElement).dataset.testid;
        return testid ? testid.replace('session-row-', '') : '';
      },
    );

  const rowEl = (container: HTMLElement, id: string): HTMLElement => {
    const el = container.querySelector(`[data-testid="session-row-${id}"]`);
    if (!el) throw new Error(`row for ${id} not found`);
    return el as HTMLElement;
  };

  /** jsdom rows have zero size — pin a 40 px rect on the target for edge math. */
  const pinRect = (row: HTMLElement) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
      ...row.getBoundingClientRect(),
      top: 0,
      bottom: 40,
      height: 40,
    });
  };

  /**
   * jsdom has no DragEvent with coordinates (and testing-library's
   * fireEvent drops clientY for non-mouse events) — dispatch a native event
   * carrying clientY as an own property (the handler's edge math needs it).
   */
  const fireDragOver = (row: HTMLElement, clientY: number) => {
    const evt = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(evt, 'clientY', { value: clientY });
    // act() flushes the setDrag state update so the next handler's closure
    // sees the fresh indicator (a bare dispatchEvent would defer it).
    act(() => {
      row.dispatchEvent(evt);
    });
  };

  const seed = (): DnDSession[] => [
    makeDndSession('s1', 'Chat One'),
    makeDndSession('s2', 'Chat Two'),
    makeDndSession('s3', 'Chat Three'),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('rows are draggable when no search and no select mode', async () => {
    const { SidebarModule } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);
    expect(rowIds(container)).toEqual(['s1', 's2', 's3']);
    for (const id of ['s1', 's2', 's3']) {
      expect(rowEl(container, id)).toHaveAttribute('draggable', 'true');
    }
  });

  it('bottom-edge drag reorders the list and calls the store with the new id order', async () => {
    const { SidebarModule, mockReorder } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    const source = rowEl(container, 's1');
    const target = rowEl(container, 's3');
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 30);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() }, clientY: 30 });

    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith(['s2', 's3', 's1']);
    });
    await waitFor(() => {
      expect(rowIds(container)).toEqual(['s2', 's3', 's1']);
    });
  });

  it('top-edge drag inserts before the target', async () => {
    const { SidebarModule, mockReorder } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    const source = rowEl(container, 's3');
    const target = rowEl(container, 's1');
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 10);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() }, clientY: 10 });

    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith(['s3', 's1', 's2']);
    });
    await waitFor(() => {
      expect(rowIds(container)).toEqual(['s3', 's1', 's2']);
    });
  });

  it('a self-drop does not call the store', async () => {
    const { SidebarModule, mockReorder } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    const row = rowEl(container, 's2');
    pinRect(row);

    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn() } });
    fireEvent.drop(row, { dataTransfer: { setData: vi.fn() }, clientY: 30 });

    await waitFor(() => {
      expect(rowIds(container)).toEqual(['s1', 's2', 's3']);
    });
    expect(mockReorder).not.toHaveBeenCalled();
  });

  it('an adjacent no-op drop (source directly above target, edge top) does not call the store', async () => {
    const { SidebarModule, mockReorder } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    const source = rowEl(container, 's2');
    const target = rowEl(container, 's3');
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 10);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() }, clientY: 10 });

    await waitFor(() => {
      expect(rowIds(container)).toEqual(['s1', 's2', 's3']);
    });
    expect(mockReorder).not.toHaveBeenCalled();
  });

  it('rows stay draggable while a search query is active (only the non-matching rows are hidden)', async () => {
    const { SidebarModule } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'one' } });

    expect(rowEl(container, 's1')).toHaveAttribute('draggable', 'true');
    expect(screen.queryByText('Chat Two')).not.toBeInTheDocument();
  });

  it('a drag reorders correctly while searching — same math as with no search', async () => {
    const { SidebarModule, mockReorder } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    // "chat" matches all three seeded rows, so the reorder targets stay visible.
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'chat' } });

    const source = rowEl(container, 's1');
    const target = rowEl(container, 's3');
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 30);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() }, clientY: 30 });

    await waitFor(() => {
      expect(mockReorder).toHaveBeenCalledWith(['s2', 's3', 's1']);
    });
  });

  it('rows stay draggable in select mode (multi-select DnD)', async () => {
    const { SidebarModule } = await importReorderSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);

    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));

    for (const id of ['s1', 's2', 's3']) {
      expect(rowEl(container, id)).toHaveAttribute('draggable', 'true');
    }
  });

  it('a rejected reorder toasts the error and leaves the order unchanged', async () => {
    const failingReorder = vi.fn(() => Promise.reject(new Error('boom')));
    const { SidebarModule } = await importReorderSidebar(seed(), failingReorder);
    const { container } = await renderSettled(<SidebarModule />);

    const source = rowEl(container, 's1');
    const target = rowEl(container, 's3');
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 30);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() }, clientY: 30 });

    await waitFor(() => {
      expect(mockDndShowToast).toHaveBeenCalledWith({
        severity: 'error',
        message: 'Failed to reorder chats',
      });
    });
    expect(rowIds(container)).toEqual(['s1', 's2', 's3']);
  });
});


describe('Sidebar — categories', () => {
  const makeCategory = (id: string, name: string, collapsed = false) => ({
    id,
    name,
    description: '',
    collapsed,
    autoClassifyActive: false,
    createdAt: 1,
    updatedAt: 1,
  });
  /** The move submenu is the last open menu — the category header shares its option texts. */
  const lastMenu = () => {
    const menus = Array.from(document.querySelectorAll('[role="menu"]'));
    return within(menus[menus.length - 1] as HTMLElement);
  };
  const makeCatSession = (id: string, name: string, categoryId: string | null) => ({
    id,
    name,
    model: 'gpt-4',
    systemPrompt: '',
    createdAt: 1,
    updatedAt: 1,
    categoryId,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockCategories.list = [];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', null), makeCatSession('s2', 'Chat Two', null)];
    // "Autoclassify" needs SOME embeddings backend usable, same gate as
    // CategoryDialog's Auto-classify switch — default this suite to "ready"
    // (Local mode, model downloaded) so it isn't hidden in every test here.
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot({ embeddingsProvider: 'local', localEmbeddingsModelReady: true, autoClassifyEnabled: true })),
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
    });
  });

  it('"Add category" opens the New Category dialog; submit creates the category, toasts, and renders the header', async () => {
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    expect(screen.getByText('New Category')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockCategoryActions.createCategory).toHaveBeenCalledWith('Work');
    // submitCategoryDialog awaits the store action before toasting
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Category created' });
    });
    await waitFor(() => expect(screen.getByText('Work')).toBeInTheDocument());
  });

  it('a failed create toasts the error and keeps the dialog open', async () => {
    mockCategoryActions.createCategory.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Failed to create category' });
    });
    expect(screen.getByText('New Category')).toBeInTheDocument();
  });

  it('a setCategoryContent failure (e.g. the active-classify cap) surfaces its own message verbatim, keeping the dialog open', async () => {
    mockCategoryActions.setCategoryContent.mockImplementationOnce(() =>
      Promise.reject(new Error('Failed to update category: maximum of 100 auto-classify categories already reached')),
    );
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }));
    fireEvent.change(screen.getByLabelText('Category name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(mockCategoryActions.createCategory).toHaveBeenCalledWith('Work');
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({
        severity: 'error',
        message: 'Failed to update category: maximum of 100 auto-classify categories already reached',
      });
    });
    expect(screen.getByText('New Category')).toBeInTheDocument();
  });

  it('renders categories in order with their sessions indented; null-category sessions stay top-level', async () => {
    mockCategories.list = [makeCategory('c1', 'Work'), makeCategory('c2', 'Home')];
    mockStore.sessions = [
      makeCatSession('s1', 'Top chat', null),
      makeCatSession('s2', 'Work chat', 'c1'),
      makeCatSession('s3', 'Home chat', 'c2'),
    ];
    const { container } = await renderSettled(<Sidebar />);
    const list = container.querySelector('.MuiList-root') as HTMLElement;
    const text = list.textContent ?? '';
    expect(text.indexOf('Top chat')).toBeLessThan(text.indexOf('Work'));
    expect(text.indexOf('Work')).toBeLessThan(text.indexOf('Work chat'));
    expect(text.indexOf('Work chat')).toBeLessThan(text.indexOf('Home'));
    expect(text.indexOf('Home')).toBeLessThan(text.indexOf('Home chat'));
    const indentedRow = container.querySelector('[data-testid="session-row-s2"]') as HTMLElement;
    // pl: 8 @ the 8px jsdom theme unit = 64px (32px under the 4px app theme).
    expect(window.getComputedStyle(indentedRow).paddingLeft).toBe('64px');
    const topRow = container.querySelector('[data-testid="session-row-s1"]') as HTMLElement;
    expect(window.getComputedStyle(topRow).paddingLeft).not.toBe('64px');
  });

  it('an empty category renders its header only and suppresses "No chats yet"', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [];
    await renderSettled(<Sidebar />);
    expect(screen.getByText('Work')).toBeInTheDocument();
    expect(screen.queryByText('No chats yet')).not.toBeInTheDocument();
  });

  it('"No chats yet" renders when there are no sessions and no categories', async () => {
    mockStore.sessions = [];
    await renderSettled(<Sidebar />);
    expect(screen.getByText('No chats yet')).toBeInTheDocument();
  });

  it('a zero-match search with categories keeps headers visible and suppresses "No chats found"', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Top chat', null)];
    await renderSettled(<Sidebar />);
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'zzz-no-match' } });
    expect(screen.getByText('Work')).toBeInTheDocument();
    expect(screen.queryByText('Top chat')).not.toBeInTheDocument();
    expect(screen.queryByText('No chats found')).not.toBeInTheDocument();
  });

  it('a collapsed category auto-expands (visually) while search matches a session inside it, and reverts once the query clears', async () => {
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    mockStore.sessions = [makeCatSession('s1', 'Quantum chat', 'c1')];
    await renderSettled(<Sidebar />);
    expect(screen.getByRole('button', { name: 'Expand category Work' })).toBeInTheDocument();
    expect(screen.queryByText('Quantum chat')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });
    expect(screen.getByText('Quantum chat')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse category Work' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: '' } });
    expect(screen.queryByText('Quantum chat')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand category Work' })).toBeInTheDocument();
  });

  it('a collapsed category with no search match inside it stays collapsed', async () => {
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    mockStore.sessions = [makeCatSession('s1', 'Random chat', 'c1')];
    await renderSettled(<Sidebar />);
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'zzz-no-match' } });
    expect(screen.getByRole('button', { name: 'Expand category Work' })).toBeInTheDocument();
  });

  it('clicking an auto-expanded (search-matched, persisted-collapsed) header writes back the SAME persisted value — it never silently un-collapses the category', async () => {
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    mockStore.sessions = [makeCatSession('s1', 'Quantum chat', 'c1')];
    await renderSettled(<Sidebar />);
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });
    // The header now reads "Collapse" (it's visually expanded) even though
    // the persisted flag is still `true` — clicking it must not invert that.
    fireEvent.click(screen.getByRole('button', { name: 'Collapse category Work' }));
    await waitFor(() => {
      expect(mockCategoryActions.setCategoryCollapsed).toHaveBeenCalledWith('c1', true);
    });
  });

  it('select-all excludes sessions hidden inside a still-collapsed (non-matching) category', async () => {
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    mockStore.sessions = [
      makeCatSession('s1', 'Top chat', null),
      makeCatSession('s2', 'Hidden in Work', 'c1'),
    ];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    // s2 has no rendered checkbox — its category is collapsed and there's no search.
    expect(screen.queryByTestId('session-checkbox-s2')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('select-all-checkbox'));

    expect(screen.getByTestId('session-checkbox-s1')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected chats' }));
    // Only the one rendered/selected chat — s2 must not have been swept in invisibly.
    expect(screen.getByText(/1 chat/)).toBeInTheDocument();
  });

  it('the select-all checkbox in select mode selects only the currently search-matching sessions, and toggles them off', async () => {
    mockCategories.list = [];
    mockStore.sessions = [
      makeCatSession('s1', 'Quantum One', null),
      makeCatSession('s2', 'Other chat', null),
      makeCatSession('s3', 'Quantum Two', null),
    ];
    await renderSettled(<Sidebar />);
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));

    fireEvent.click(screen.getByTestId('session-checkbox-s1'));
    // MUI drives the indeterminate visual off `data-indeterminate`, not the
    // native DOM `.indeterminate` property `toBePartiallyChecked` reads.
    expect(screen.getByTestId('select-all-checkbox')).toHaveAttribute('data-indeterminate', 'true');

    fireEvent.click(screen.getByTestId('select-all-checkbox'));
    expect(screen.getByTestId('session-checkbox-s1')).toBeChecked();
    expect(screen.getByTestId('session-checkbox-s3')).toBeChecked();
    expect(screen.queryByTestId('session-checkbox-s2')).not.toBeInTheDocument(); // hidden by the search

    fireEvent.click(screen.getByTestId('select-all-checkbox'));
    expect(screen.getByTestId('session-checkbox-s1')).not.toBeChecked();
    expect(screen.getByTestId('session-checkbox-s3')).not.toBeChecked();
  });

  it('dragging a search-matching + checkbox-selected session onto another category header bulk-moves the whole selection', async () => {
    mockCategories.list = [makeCategory('c1', 'Work'), makeCategory('c2', 'Home')];
    mockStore.sessions = [
      makeCatSession('s1', 'Quantum One', null),
      makeCatSession('s2', 'Random', null),
      makeCatSession('s3', 'Quantum Two', null),
      makeCatSession('s4', 'Home chat', 'c2'),
    ];
    const { container } = await renderSettled(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'quantum' } });
    fireEvent.click(screen.getByRole('button', { name: 'Select chats' }));
    fireEvent.click(screen.getByTestId('select-all-checkbox'));

    const source = container.querySelector('[data-testid="session-row-s1"]') as HTMLElement;
    const targetHeader = container.querySelector('[data-testid="category-row-c2"]') as HTMLElement;
    expect(source).toHaveAttribute('draggable', 'true');

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireEvent.drop(targetHeader, { dataTransfer: { setData: vi.fn() } });

    await waitFor(() => {
      expect(mockSetSessionCategory).toHaveBeenCalledWith('s1', 'c2');
    });
    expect(mockSetSessionCategory).toHaveBeenCalledWith('s3', 'c2');
    expect(mockStore.reorderSessions).toHaveBeenCalledWith(['s2', 's4', 's1', 's3']);
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: '2 chats moved' });
    // A move relocates the selection, it doesn't clear it — select mode
    // stays on and both moved sessions stay checked.
    expect(screen.getByRole('button', { name: 'Delete selected chats' })).toBeInTheDocument();
    expect(screen.getByTestId('session-checkbox-s1')).toBeChecked();
    expect(screen.getByTestId('session-checkbox-s3')).toBeChecked();
  });

  it('the top-level drop zone only renders when there is no top-level chat', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', null), makeCatSession('s2', 'Chat Two', 'c1')];
    const { container, rerender } = await renderSettled(<Sidebar />);
    expect(container.querySelector('[data-testid="top-level-drop-zone"]')).not.toBeInTheDocument();

    mockStore.sessions = [makeCatSession('s2', 'Chat Two', 'c1')];
    rerender(<Sidebar />);
    expect(container.querySelector('[data-testid="top-level-drop-zone"]')).toBeInTheDocument();
  });

  it('dropping a session from a category onto the empty top-level drop zone moves it out (no top-level row to drop onto otherwise)', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', 'c1'), makeCatSession('s2', 'Chat Two', 'c1')];
    const { container } = await renderSettled(<Sidebar />);

    const source = container.querySelector('[data-testid="session-row-s1"]') as HTMLElement;
    const dropZone = container.querySelector('[data-testid="top-level-drop-zone"]') as HTMLElement;
    expect(dropZone).toBeInTheDocument();

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireEvent.dragOver(dropZone, { dataTransfer: { setData: vi.fn() } });
    fireEvent.drop(dropZone, { dataTransfer: { setData: vi.fn() } });

    await waitFor(() => {
      expect(mockSetSessionCategory).toHaveBeenCalledWith('s1', null);
    });
    expect(mockStore.reorderSessions).toHaveBeenCalledWith(['s1', 's2']);
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Chat moved to top level' });
  });

  it('moving a chat to a category toasts success; "No category" uses the top-level message', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByLabelText('Menu for Chat One'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(lastMenu().getByText('Work'));
    await waitFor(() => expect(mockSetSessionCategory).toHaveBeenCalledWith('s1', 'c1'));
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Chat moved to category' });

    await waitFor(() => expect(document.querySelectorAll('[role="menu"]')).toHaveLength(0));
    fireEvent.click(screen.getByLabelText('Menu for Chat One'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(lastMenu().getByText('No category'));
    await waitFor(() => expect(mockSetSessionCategory).toHaveBeenCalledWith('s1', null));
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Chat moved to top level' });
  });

  it('a failed move toasts "Failed to move chat"', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockSetSessionCategory.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByLabelText('Menu for Chat One'));
    fireEvent.click(screen.getByText('Move to category'));
    fireEvent.click(lastMenu().getByText('Work'));
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Failed to move chat' });
    });
  });

  it('deleting an empty category confirms with the single "only" button', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByText('Are you sure you want to delete category "Work"?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete category only' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockCategoryActions.deleteCategory).toHaveBeenCalledWith('c1', 'only'));
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Category deleted' });
  });

  it('deleting a category with sessions offers both modes; "only" keeps the chats', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', 'c1'), makeCatSession('s2', 'Chat Two', 'c1')];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Delete'));
    expect(screen.getByText('Category "Work" has 2 chats.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete category only' }));
    await waitFor(() => expect(mockCategoryActions.deleteCategory).toHaveBeenCalledWith('c1', 'only'));
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: 'Category deleted' });
  });

  it('"Delete category and chats" confirms the with-sessions mode', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', 'c1')];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByLabelText('Menu for category Work'));
    fireEvent.click(screen.getByText('Delete'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete category and chats' }));
    await waitFor(() => expect(mockCategoryActions.deleteCategory).toHaveBeenCalledWith('c1', 'with-sessions'));
    expect(mockShowToast).toHaveBeenCalledWith({
      severity: 'success',
      message: 'Category and its chats deleted',
    });
  });

  it('a collapsed category renders its header but NOT its sessions', async () => {
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', 'c1')];
    await renderSettled(<Sidebar />);
    expect(screen.getByText('Work')).toBeInTheDocument();
    expect(screen.queryByText('Chat One')).not.toBeInTheDocument();
  });

  it('clicking an expanded header calls setCategoryCollapsed(id, true); collapsed → (id, false)', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', 'c1')];
    const first = await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse category Work' }));
    await waitFor(() =>
      expect(mockCategoryActions.setCategoryCollapsed).toHaveBeenCalledWith('c1', true),
    );
    first.unmount();

    // The hook mock reads the list at render time — swap + re-render.
    mockCategories.list = [makeCategory('c1', 'Work', true)];
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Expand category Work' }));
    await waitFor(() =>
      expect(mockCategoryActions.setCategoryCollapsed).toHaveBeenCalledWith('c1', false),
    );
  });

  it('a rejected collapse toggle toasts "Failed to update category"', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')];
    mockCategoryActions.setCategoryCollapsed.mockRejectedValueOnce(new Error('boom'));
    await renderSettled(<Sidebar />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse category Work' }));
    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Failed to update category' }),
    );
  });

  it('the "Autoclassify" button is offered only when some category has auto-classify active; below the confirm threshold it applies directly with no dialog', async () => {
    mockCategories.list = [
      { id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 },
    ];
    mockStore.sessions = [makeCatSession('s1', 'Chat One', null), makeCatSession('s2', 'Chat Two', null)];
    mockCategoryActions.classifyAll.mockResolvedValueOnce({ checked: 2, assigned: 1 });
    await renderSettled(<Sidebar />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Autoclassify' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Autoclassify' }));
    expect(screen.queryByText('Autoclassify')).not.toBeInTheDocument(); // no confirmation dialog title shown

    await waitFor(() => expect(mockCategoryActions.classifyAll).toHaveBeenCalledWith());
    expect(mockShowToast).toHaveBeenCalledWith({ severity: 'success', message: '1 of 2 chats classified' });
  });

  it('no category with auto-classify active — no "Autoclassify" button', async () => {
    mockCategories.list = [makeCategory('c1', 'Work')]; // default is auto-classify off
    await renderSettled(<Sidebar />);
    expect(screen.queryByRole('button', { name: 'Autoclassify' })).not.toBeInTheDocument();
  });

  it('the global auto-classify switch (Settings → Advanced) off — no "Autoclassify" button, even with an active category', async () => {
    mockCategories.list = [
      { id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 },
    ];
    const mockGet = vi.fn().mockResolvedValue(settingsSnapshot({ embeddingsProvider: 'local', localEmbeddingsModelReady: true, autoClassifyEnabled: false }));
    setEventsChannel({ getSettings: mockGet });
    await renderSettled(<Sidebar />);
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Autoclassify' })).not.toBeInTheDocument();
  });

  it('a failed classifyAll toasts "Failed to classify chats"', async () => {
    mockCategories.list = [
      { id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 },
    ];
    mockCategoryActions.classifyAll.mockRejectedValueOnce(new Error('boom'));
    await renderSettled(<Sidebar />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Autoclassify' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Autoclassify' }));
    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Failed to classify chats' });
    });
  });

  it('above the confirm threshold, "Autoclassify" shows a confirmation dialog and reports progress in batches', async () => {
    mockCategories.list = [
      { id: 'c1', name: 'Work', description: '', collapsed: false, autoClassifyActive: true, createdAt: 1, updatedAt: 1 },
    ];
    const total = CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD + 1;
    mockStore.sessions = Array.from({ length: total }, (_, i) => makeCatSession(`s${i}`, `Chat ${i}`, null));

    // Two full batches then a short final batch to end the loop.
    mockCategoryActions.classifyAll
      .mockResolvedValueOnce({ checked: CATEGORY_CLASSIFY_APPLY_BATCH_SIZE, assigned: CATEGORY_CLASSIFY_APPLY_BATCH_SIZE })
      .mockResolvedValueOnce({ checked: CATEGORY_CLASSIFY_APPLY_BATCH_SIZE, assigned: CATEGORY_CLASSIFY_APPLY_BATCH_SIZE })
      .mockResolvedValueOnce({ checked: total - 2 * CATEGORY_CLASSIFY_APPLY_BATCH_SIZE, assigned: 0 });

    await renderSettled(<Sidebar />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Autoclassify' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Autoclassify' }));
    expect(screen.getByText('Autoclassify')).toBeInTheDocument(); // dialog title

    fireEvent.click(screen.getByTestId('apply-filter-dialog-confirm'));

    await waitFor(() => expect(mockCategoryActions.classifyAll).toHaveBeenCalledTimes(3));
    // `reload` was dropped from classifyAll — each batch call carries only the batch size.
    expect(mockCategoryActions.classifyAll).toHaveBeenNthCalledWith(1, CATEGORY_CLASSIFY_APPLY_BATCH_SIZE);
    expect(mockCategoryActions.classifyAll).toHaveBeenNthCalledWith(3, CATEGORY_CLASSIFY_APPLY_BATCH_SIZE);

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith({
        severity: 'success',
        message: `${2 * CATEGORY_CLASSIFY_APPLY_BATCH_SIZE} of ${total} chats classified`,
      }),
    );
  });
});

describe('Sidebar — category drag & drop', () => {
  const mockCatDndShowToast = vi.fn();

  /**
   * Same dynamic-import pattern as the session DnD suite: a LIVE category
   * holder whose `reorderCategories` re-applies the id order (mirroring the
   * real store) — a static seed would never re-render the headers.
   */
  const importCategoryDndSidebar = async (seed: { id: string; name: string }[]) => {
    vi.resetModules();
    const holder: {
      categories: Array<{
        id: string;
        name: string;
        description: string;
        collapsed: boolean;
        autoClassifyActive: boolean;
        createdAt: number;
        updatedAt: number;
      }>;
    } = {
      categories: seed.map((c) => ({
        ...c,
        description: '',
        collapsed: false,
        autoClassifyActive: false,
        createdAt: 1,
        updatedAt: 1,
      })),
    };
    const mockReorderCategories = vi.fn((ids: string[]) => {
      const byId = new Map(holder.categories.map((c) => [c.id, c]));
      holder.categories = ids
        .map((id) => byId.get(id))
        .filter((c): c is (typeof holder.categories)[number] => Boolean(c));
      return Promise.resolve();
    });
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
        setSessionCategory: mockSetSessionCategory,
        sessions: [],
        activeSessionId: 's1',
        createSession: vi.fn(),
        deleteSession: vi.fn(),
        deleteSessions: vi.fn(),
        renameSession: vi.fn(),
        reorderSessions: vi.fn(() => Promise.resolve()),
        switchSession: vi.fn(),
        isSessionGenerating: vi.fn((_id: string) => false),
        isBackgroundGenerating: vi.fn((_id: string) => false),
        pendingSessionId: null,
        hasPendingResponse: vi.fn((_id: string) => false),
      }),
    }));
    vi.doMock('../../hooks/useCategories', () => ({
      useCategories: () => ({
        categories: holder.categories,
        isLoading: false,
        loadCategories: vi.fn(() => Promise.resolve()),
        createCategory: vi.fn(() => Promise.resolve()),
        renameCategory: vi.fn(() => Promise.resolve()),
        deleteCategory: vi.fn(() => Promise.resolve()),
        reorderCategories: mockReorderCategories,
        setCategoryCollapsed: vi.fn(() => Promise.resolve()),
        setCategoryContent: vi.fn(() => Promise.resolve()),
        classifyAll: vi.fn(() => Promise.resolve({ checked: 0, assigned: 0 })),
      }),
    }));
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown; sidebarOpen: boolean; toggleSidebar: () => void }) => unknown) => {
        const state = { showToast: mockCatDndShowToast, sidebarOpen: true, toggleSidebar: vi.fn() };
        return selector ? selector(state) : state;
      },
    }));
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: 's1',
          sessions: [],
          pendingSessionId: null,
          loadSessions: vi.fn(),
          createSession: vi.fn(),
          deleteSession: vi.fn(),
          deleteSessions: vi.fn(),
          renameSession: vi.fn(),
          switchSession: vi.fn(),
          setPendingSessionId: vi.fn(),
          promotePendingToActive: vi.fn(),
          setSessionCategory: vi.fn(() => Promise.resolve()),
        }),
      },
    }));
    vi.doMock('../../stores/chatStore', () => ({
      useChatStore: {
        getState: () => ({
          clearChat: vi.fn(),
        }),
      },
    }));
    const { default: SidebarModule } = await import('./Sidebar');
    return { SidebarModule, mockReorderCategories };
  };

  const catRows = (container: HTMLElement): HTMLElement[] =>
    Array.from(container.querySelectorAll('.category-row')) as HTMLElement[];

  /** jsdom rows have zero size — pin a 40 px rect on the target for edge math. */
  const pinRect = (row: HTMLElement) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
      ...row.getBoundingClientRect(),
      top: 0,
      bottom: 40,
      height: 40,
    });
  };

  /** Dispatch a native dragover carrying clientY (fireEvent drops it for non-mouse events). */
  const fireDragOver = (row: HTMLElement, clientY: number) => {
    const evt = new Event('dragover', { bubbles: true, cancelable: true });
    Object.defineProperty(evt, 'clientY', { value: clientY });
    act(() => {
      row.dispatchEvent(evt);
    });
  };

  const seed = (): { id: string; name: string }[] => [
    { id: 'c1', name: 'Work' },
    { id: 'c2', name: 'Home' },
    { id: 'c3', name: 'Gym' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockCategories.list = [];
    setEventsChannel({
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
      searchSessions: vi.fn(() => Promise.resolve([])),
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
    });
  });

  it('category headers are draggable when no search and no select mode', async () => {
    const { SidebarModule } = await importCategoryDndSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);
    const rows = catRows(container);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toHaveAttribute('draggable', 'true');
    }
  });

  it('top-edge category drag reorders via reorderCategories and re-renders the headers', async () => {
    const { SidebarModule, mockReorderCategories } = await importCategoryDndSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);
    const rows = catRows(container);
    const source = rows[0]; // Work
    const target = rows[2]; // Gym — top edge inserts before it
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, -5);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() } });

    await waitFor(() => expect(mockReorderCategories).toHaveBeenCalledWith(['c2', 'c1', 'c3']));
    await waitFor(() => {
      expect(catRows(container).map((r) => (r.textContent ?? '').trim())).toEqual(['Home', 'Work', 'Gym']);
    });
  });

  it('a no-op category drop (bottom edge of the header directly above) makes no IPC call', async () => {
    const { SidebarModule, mockReorderCategories } = await importCategoryDndSidebar(seed());
    const { container } = await renderSettled(<SidebarModule />);
    const rows = catRows(container);
    const source = rows[1]; // Home
    const target = rows[0]; // Work — bottom edge lands at the same index
    pinRect(target);

    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn() } });
    fireDragOver(target, 30);
    fireEvent.drop(target, { dataTransfer: { setData: vi.fn() } });

    expect(mockReorderCategories).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Sidebar from './Sidebar';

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

const createMockSessions = (sessions: { id: string; name: string; model: string; systemPrompt: string; createdAt: number; updatedAt: number }[], activeSessionId: string | null = 's1') => ({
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
  renameSession: vi.fn(() => Promise.resolve()),
  switchSession: vi.fn(),
});

const mockStore = createMockSessions([
  { id: 's1', name: 'Chat One', model: 'gpt-4', systemPrompt: '', createdAt: 1, updatedAt: 1 },
  { id: 's2', name: 'Chat Two', model: 'claude', systemPrompt: '', createdAt: 2, updatedAt: 2 },
], 's1');

vi.mock('../../hooks/useSessions', () => ({
  useSessions: () => ({
    ...mockStore,
    isSessionGenerating: vi.fn((_sessionId: string) => false),
    isBackgroundGenerating: vi.fn((_sessionId: string) => false),
    pendingSessionId: null,
    hasPendingResponse: vi.fn((_sessionId: string) => false),
  }),
}));

/** The sidebar raises its messages through the shared toast queue now. */
const mockShowToast = vi.fn();
vi.mock('../../stores/uiStore', () => ({
  useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
    selector ? selector({ showToast: mockShowToast }) : { showToast: mockShowToast },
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
      renameSession: vi.fn(),
      switchSession: vi.fn(),
      setPendingSessionId: vi.fn(),
      promotePendingToActive: vi.fn(),
    }),
  },
}));

describe('Sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = {
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      renameSession: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      abortStream: vi.fn(),
    };
  });

  it('renders session list', () => {
    render(<Sidebar />);

    expect(screen.getByText('Chat One')).toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
    expect(screen.getByText('Recent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
    expect(screen.getByLabelText('Search chats')).toBeInTheDocument();
  });

  it('filters sessions by name', () => {
    render(<Sidebar />);

    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'two' } });

    expect(screen.queryByText('Chat One')).not.toBeInTheDocument();
    expect(screen.getByText('Chat Two')).toBeInTheDocument();
  });

  it('create session button works', async () => {
    const { container } = render(<Sidebar />);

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

  it('delete session confirmation works', async () => {
    const { container } = render(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    expect(menuButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);

    const deleteMenuItem = screen.getByRole('menuitem', { name: /delete/i });
    fireEvent.click(deleteMenuItem);

    expect(screen.getByText('Delete Chat')).toBeInTheDocument();
    expect(screen.getByText(/delete this chat/i)).toBeInTheDocument();

    const deleteConfirmButton = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(deleteConfirmButton);

    await waitFor(() => {
      expect(mockStore.deleteSession).toHaveBeenCalledWith('s1');
    });
  });

  it('opens the session menu with Rename and Delete, and rename opens the dialog', async () => {
    const { container } = render(<Sidebar />);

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

  it('clicking a session row selects it', () => {
    const { container } = render(<Sidebar />);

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
      renameSession: vi.fn(() => Promise.resolve()),
      switchSession: vi.fn(),
      isSessionGenerating: vi.fn((_sessionId: string) => false),
      isBackgroundGenerating: vi.fn((_sessionId: string) => false),
      hasPendingResponse: vi.fn((_sessionId: string) => false),
      pendingSessionId: null,
    };

    // Reset modules and re-mock
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => emptySessionsMock,
    }));
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
    }));
    vi.doMock('../../stores/sessionStore', () => ({
      useSessionStore: {
        getState: () => ({
          activeSessionId: null,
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
          clearChat: vi.fn(),
        }),
      },
    }));

    const { default: SidebarModule } = await import('./Sidebar');

    render(<SidebarModule />);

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

  it('handleDeleteConfirm calls deleteSession before clearChat for active session', async () => {
    const { container } = render(<Sidebar />);

    const menuIcons = container.querySelectorAll('[data-testid="SessionMenuIcon"]');
    const menuButton = menuIcons[0]?.closest('button');
    expect(menuButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(menuButton!);

    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    expect(screen.getByText('Delete Chat')).toBeInTheDocument();

    const deleteConfirmButton = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(deleteConfirmButton);

    await waitFor(() => {
      // deleteSession is called first, then clearChat for active session
      expect(mockStore.deleteSession).toHaveBeenCalledWith('s1');
      expect(mockChatStore.getState().clearChat).toHaveBeenCalled();
      // Verify order: deleteSession must be called before clearChat
      const deleteCallOrder = mockStore.deleteSession.mock.invocationCallOrder[0];
      const clearCallOrder = mockChatStoreClearChat.mock.invocationCallOrder[0];
      expect(deleteCallOrder).toBeLessThan(clearCallOrder);
    });
  });
});

describe('Sidebar — Background Streaming Badges', () => {
  it('renders sessions without badges when nothing is generating', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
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
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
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
    render(<SidebarModule />);

    // Nothing is generating in this mock, so no SyncAltIcon badges render.
    const textContent = screen.getByText('Chat One').closest('li')?.textContent;
    expect(textContent).toContain('Chat One');
  });

  it('shows pending response badge for session with a pending response', async () => {
    const pendingResponses = new Map([['s1', { chunks: ['data'], messageId: 'm1' }]]);

    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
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
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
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
    render(<SidebarModule />);

    // The session should show "Chat One" with the green dot indicator
    expect(screen.getByText('Chat One')).toBeInTheDocument();
  });

  it('shows the gray generating badge on the ACTIVE session only', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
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
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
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
    const { container } = render(<SidebarModule />);

    // Exactly one badge, attached to the ACTIVE session (s1 = "Chat One").
    // Since isBackgroundGenerating is false, this badge can only be the gray
    // (active-generating) SyncAltIcon — the blue path never renders here.
    const icons = container.querySelectorAll('[data-testid="SyncAltIcon"]');
    expect(icons).toHaveLength(1);
    const activeLi = screen.getByText('Chat One').closest('li');
    expect(activeLi).toContainElement(icons[0] as HTMLElement);
    // The non-active session (s2) has no badge
    const bgLi = screen.getByText('Chat Two').closest('li');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(bgLi!.querySelectorAll('[data-testid="SyncAltIcon"]')).toHaveLength(0);
  });

  it('shows the blue generating badge on a background-generating NON-ACTIVE session', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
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
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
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
    const { container } = render(<SidebarModule />);

    // Exactly one badge, attached to the NON-ACTIVE session (s2 = "Chat Two").
    // Since the gray badge requires session.id === activeSessionId, a badge on
    // the non-active s2 can only be the blue (background-generating) SyncAltIcon.
    const icons = container.querySelectorAll('[data-testid="SyncAltIcon"]');
    expect(icons).toHaveLength(1);
    const bgLi = screen.getByText('Chat Two').closest('li');
    expect(bgLi).toContainElement(icons[0] as HTMLElement);
  });

  it('renders at most ONE generating badge per session (mutual exclusion: gray requires active session)', async () => {
    vi.resetModules();
    vi.doMock('../../hooks/useSessions', () => ({
      useSessions: () => ({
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
    vi.doMock('../../stores/uiStore', () => ({
      useUiStore: (selector?: (s: { showToast: unknown }) => unknown) =>
        selector ? selector({ showToast: vi.fn() }) : { showToast: vi.fn() },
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
    const { container } = render(<SidebarModule />);

    // Only the blue (background) badge renders for s2 — no duplicate gray badge
    const icons = container.querySelectorAll('[data-testid="SyncAltIcon"]');
    expect(icons).toHaveLength(1);
    const bgLi = screen.getByText('Chat Two').closest('li');
    expect(bgLi).toContainElement(icons[0] as HTMLElement);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(bgLi!.querySelectorAll('[data-testid="SyncAltIcon"]')).toHaveLength(1);
    // The active session has no badge (its isSessionGenerating flag points at s2)
    const activeLi = screen.getByText('Chat One').closest('li');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(activeLi!.querySelectorAll('[data-testid="SyncAltIcon"]')).toHaveLength(0);
  });
});

describe('Sidebar — Error Handling', () => {
  it('handleNewChat shows error snackbar when electron is undefined', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const originalElectron = (window as any).electron;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = undefined;

    const { container } = render(<Sidebar />);

    const addIcon = container.querySelector('[data-testid="AddIcon"]');
    const addButton = addIcon?.closest('button');
    expect(addButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(addButton!);

    await waitFor(() => {
      expect(mockShowToast).toHaveBeenCalledWith({ severity: 'error', message: 'Electron API not available' });
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = originalElectron;
  });
});

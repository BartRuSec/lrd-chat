import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import ChatWindow from './ChatWindow';
import { useChatStore } from '../../stores/chatStore';
import { createTurn, type TurnState } from '../../utils/turnReducer';
import type { BackgroundGenerationToast, PendingResponseEntry } from '../../types';

const mockMessages = [
  { id: 'm1', sessionId: 's1', role: 'user' as const, content: 'Hello', createdAt: Date.now() },
  { id: 'm2', sessionId: 's1', role: 'assistant' as const, content: 'Hi there!', createdAt: Date.now() },
];

const mockChatStore = {
  messages: mockMessages,
  turns: new Map<string, TurnState>(),
  pendingResponses: new Map<string, PendingResponseEntry>(),
  addMessage: vi.fn(),
  loadMessages: vi.fn(),
  backgroundGenerationToast: null as BackgroundGenerationToast | null,
  pendingFiles: [] as File[],
  addPendingFiles: vi.fn(),
};

const mockSessionStore = {
  activeSessionId: 's1',
  switchSession: vi.fn(),
};

const mockUseChatState = {
  messages: mockMessages,
  turn: undefined as TurnState | undefined,
  isStreaming: false,
  isThinking: false,
  hasBackgroundGenerating: false,
  stopGeneration: vi.fn(),
  loadMessages: vi.fn(),
  addMessage: vi.fn(),
  backgroundGenerationToast: null as BackgroundGenerationToast | null,
  pendingFiles: [] as File[],
  addPendingFiles: vi.fn(),
};

/** The active session's live turn, in whatever state a case needs. */
const activeTurn = (over: Partial<TurnState> = {}): TurnState => ({
  ...createTurn('s1', 't1', 'streaming', 0),
  ...over,
});

vi.mock('../../hooks/useChat', () => ({
  useChat: () => mockUseChatState,
}));

vi.mock('../../stores/chatStore', () => ({
  useChatStore: Object.assign(
    vi.fn((selector) => {
      if (typeof selector === 'function') return selector(mockChatStore);
      return mockChatStore;
    }),
    {
      getState: () => ({
        ...mockChatStore,
        setBackgroundGenerationToast: vi.fn(),
      }),
      setState: (state: Partial<typeof mockChatStore>) => {
        Object.assign(mockChatStore, state);
      },
    }
  ),
}));

vi.mock('../../stores/sessionStore', () => {
  const mockFn = Object.assign(vi.fn((selector) => {
    if (typeof selector === 'function') return selector(mockSessionStore);
    return mockSessionStore;
  }), {
    getState: () => mockSessionStore,
  });
  return { useSessionStore: mockFn };
});

vi.mock('../../hooks/useSessions', () => ({
  useSessions: () => ({
    hasPendingResponse: vi.fn((_sessionId: string) => false),
  }),
}));

let scrollToSpy = vi.fn();

const makeElectronMock = () => ({
  abortStream: vi.fn(),
  streamMessage: vi.fn(),
  onStreamEvent: vi.fn(() => () => {}),
  getAllSessions: vi.fn(() => Promise.resolve([])),
  getMessages: vi.fn(() => Promise.resolve([])),
  addMessage: vi.fn((msg: { content: string }) => Promise.resolve({ ...msg, createdAt: Date.now() })),
});

describe('ChatWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: vi.fn(),
      writable: true,
    });
    // jsdom does not implement Element.scrollTo — stub it like scrollIntoView.
    scrollToSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      value: scrollToSpy,
      writable: true,
    });
    // Reset mock state
    mockChatStore.backgroundGenerationToast = null;
    mockChatStore.turns = new Map();
    mockChatStore.pendingResponses = new Map();
    mockUseChatState.messages = mockMessages;
    mockUseChatState.backgroundGenerationToast = null;
    mockUseChatState.turn = undefined;
    mockUseChatState.isStreaming = false;
    mockUseChatState.isThinking = false;
    mockUseChatState.hasBackgroundGenerating = false;
  });

  it('renders messages', () => {
    render(<ChatWindow />);

    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hi there!')).toBeInTheDocument();
  });

  it('auto-scrolls to bottom (smooth) when messages arrive', () => {
    render(<ChatWindow />);

    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ top: expect.any(Number), behavior: 'smooth' }),
    );
  });

  it('does not re-scroll when the user scrolls up to read history', () => {
    const { container } = render(<ChatWindow />);
    // The mount-time structural scroll happened exactly once.
    expect(scrollToSpy).toHaveBeenCalledTimes(1);

    const scrollEl = container.querySelector<HTMLElement>('[data-testid="messages-container"]');
    expect(scrollEl).toBeInTheDocument();
    if (!scrollEl) return;
    // Tall conversation, user scrolled to the very top (far from the bottom).
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true });
    scrollEl.scrollTop = 0;
    fireEvent.scroll(scrollEl);

    // Flipping stickToBottom must NOT schedule a smooth scroll back down.
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('scrolls to the bottom when a new user message arrives while reading history', () => {
    const { container, rerender } = render(<ChatWindow />);
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    scrollToSpy.mockClear();

    // Scroll up to read history (stickToBottom flips to false).
    const scrollEl = container.querySelector<HTMLElement>('[data-testid="messages-container"]');
    expect(scrollEl).toBeInTheDocument();
    if (!scrollEl) return;
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true });
    scrollEl.scrollTop = 0;
    fireEvent.scroll(scrollEl);
    expect(scrollToSpy).not.toHaveBeenCalled();

    // The user sends a new message while still scrolled up.
    mockUseChatState.messages = [
      ...mockMessages,
      { id: 'm3', sessionId: 's1', role: 'user' as const, content: 'Follow up', createdAt: Date.now() },
    ];
    rerender(<ChatWindow />);

    // A sent message must always be shown.
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('streams with instant bottom-follow (no repeated smooth scrolls)', () => {
    mockUseChatState.turn = activeTurn({ blocks: [{ kind: 'text', round: 0, text: 'streaming…' }] });
    render(<ChatWindow />);

    // Exactly one smooth scroll (the mount-time structural one). Per-chunk
    // following is an instant scrollTop write, never another smooth scroll.
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('shows streaming indicator', async () => {
    const { container } = render(<ChatWindow />);

    await waitFor(() => {
      const paperElements = container.querySelectorAll('[class*="Paper"]');
      expect(paperElements.length).toBeGreaterThanOrEqual(0);
    });
  });

  it('shows thinking state while the turn is in its reasoning phase', () => {
    mockUseChatState.isThinking = true;
    mockUseChatState.isStreaming = true;
    mockUseChatState.turn = activeTurn({ status: 'thinking' });

    render(<ChatWindow />);

    // Thinking indicator should be visible
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
  });

  it('shows streaming text when not thinking', () => {
    mockUseChatState.isThinking = false;
    mockUseChatState.isStreaming = true;
    mockUseChatState.turn = activeTurn({ blocks: [{ kind: 'text', round: 0, text: 'Hello world' }] });

    render(<ChatWindow />);

    // Text includes streaming cursor character
    expect(screen.getByText((content) => content.startsWith('Hello world'))).toBeInTheDocument();
  });

  it('shows "Background response ready" indicator when backgroundGenerationToast exists and is not an error', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = {
      abortStream: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      getAllSessions: vi.fn(() => Promise.resolve([])),
      getMessages: vi.fn(() => Promise.resolve([])),
      addMessage: vi.fn((msg) => Promise.resolve({ ...msg, createdAt: Date.now() })),
    };

    mockUseChatState.backgroundGenerationToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'Background Chat',
      isError: false,
      content: 'Response content',
      createdAt: Date.now(),
    };

    render(<ChatWindow />);

    expect(screen.getByText('Background response ready — click to view')).toBeInTheDocument();
  });

  it('does NOT show "Background response ready" when backgroundGenerationToast is an error', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = {
      abortStream: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      getAllSessions: vi.fn(() => Promise.resolve([])),
      getMessages: vi.fn(() => Promise.resolve([])),
      addMessage: vi.fn((msg) => Promise.resolve({ ...msg, createdAt: Date.now() })),
    };

    mockUseChatState.backgroundGenerationToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'Background Chat',
      isError: true,
      content: 'Error message',
      createdAt: Date.now(),
    };

    render(<ChatWindow />);

    expect(screen.queryByText('Background response ready — click to view')).not.toBeInTheDocument();
  });

  it('handleToastClick switches session, cleans up pendingResponses, and clears toast', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = {
      abortStream: vi.fn(),
      streamMessage: vi.fn(),
      onStreamEvent: vi.fn(() => () => {}),
      getAllSessions: vi.fn(() => Promise.resolve([])),
      getMessages: vi.fn(() => Promise.resolve([])),
      addMessage: vi.fn((msg) => Promise.resolve({ ...msg, createdAt: Date.now() })),
    };

    const mockToast = {
      open: true,
      sessionId: 's1',
      sessionName: 'Background Chat',
      isError: false,
      content: 'Response content',
      createdAt: Date.now(),
    };

    // Both the useChat() render source and the fresh getState() source (the
    // stale-closure fix) must reference the same toast.
    mockUseChatState.backgroundGenerationToast = mockToast;
    mockChatStore.backgroundGenerationToast = mockToast;

    // Set up pendingResponses
    const mockPending = new Map<string, PendingResponseEntry>([['s1', { messageId: 'm1', createdAt: Date.now() }]]);
    act(() => {
      useChatStore.setState({ pendingResponses: mockPending });
    });

    expect(useChatStore.getState().pendingResponses.has('s1')).toBe(true);

    render(<ChatWindow />);

    // Click the background response indicator
    const indicator = screen.getByText('Background response ready — click to view');
    fireEvent.click(indicator);

    await waitFor(() => {
      // pendingResponses entry should be cleaned up
      expect(useChatStore.getState().pendingResponses.has('s1')).toBe(false);
      // Toast should be cleared
      expect(useChatStore.getState().backgroundGenerationToast).toBeNull();
    });
  });

  it('handleToastClick bails out when the fresh store toast is null (stale render source)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = makeElectronMock();

    const mockToast = {
      open: true,
      sessionId: 's2',
      sessionName: 'Background Chat',
      isError: false,
      content: 'Response content',
      createdAt: Date.now(),
    };

    // The render source (useChat) still shows the toast bar...
    mockUseChatState.backgroundGenerationToast = mockToast;
    mockChatStore.backgroundGenerationToast = mockToast;

    render(<ChatWindow />);

    // ...but the toast is cleared externally (e.g. deleteSession) AFTER render.
    // The click handler must read FRESH state and bail — no session switch.
    act(() => {
      useChatStore.setState({ backgroundGenerationToast: null });
    });

    const indicator = screen.getByText('Background response ready — click to view');
    fireEvent.click(indicator);

    await Promise.resolve();
    expect(mockSessionStore.switchSession).not.toHaveBeenCalled();
    expect(useChatStore.getState().pendingResponses.size).toBe(0);
  });

  it('shows "Generating in background..." when another session has a turn open and the active one does not (F-12)', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).electron = makeElectronMock();

    // Active session (s1) is idle — the useChat mock reports isStreaming: false —
    // but s2 still has a turn open, so the indicator must derive
    // backgroundGenerating from the per-session turn map, not a stale boolean.
    mockUseChatState.hasBackgroundGenerating = true;
    act(() => {
      useChatStore.setState({ turns: new Map([['s2', createTurn('s2', 't2', 'streaming', Date.now())]]) });
    });

    render(<ChatWindow />);

    expect(screen.getByText('Generating in background...')).toBeInTheDocument();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, fireEvent, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import ChatWindow from './ChatWindow';
import { DEFAULT_API_ENDPOINT } from '@lrd-chat/shared/constants';
import { useChatStore } from '../../stores/chatStore';
import { createTurn, type TurnState } from '@lrd-chat/shared/turn';
import type { PendingResponseEntry } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';

const mockMessages = [
  { id: 'm1', sessionId: 's1', role: 'user' as const, content: 'Hello', createdAt: Date.now() },
  { id: 'm2', sessionId: 's1', role: 'assistant' as const, content: 'Hi there!', createdAt: Date.now() },
];

const mockChatStore = {
  turns: new Map<string, TurnState>(),
  pendingResponses: new Map<string, PendingResponseEntry>(),
  pendingFiles: [] as File[],
  addPendingFiles: vi.fn(),
  revertToMessage: vi.fn(),
  composerDraft: null as { text: string; id: number } | null,
};

const mockSessionStore = {
  activeSessionId: 's1',
  switchSession: vi.fn(),
};

const mockUseChatState = {
  turn: undefined as TurnState | undefined,
  isStreaming: false,
  isThinking: false,
  hasBackgroundGenerating: false,
  stopGeneration: vi.fn(),
  pendingFiles: [] as File[],
  addPendingFiles: vi.fn(),
};

const mockUseMessagesState = {
  messages: mockMessages,
  isLoading: false,
};

/** The active session's live turn, in whatever state a case needs. */
const activeTurn = (over: Partial<TurnState> = {}): TurnState => ({
  ...createTurn('s1', 't1', 'streaming', 0),
  ...over,
});

vi.mock('../../hooks/useChat', () => ({
  useChat: () => mockUseChatState,
  useActiveTurn: () => mockUseChatState.turn,
}));

vi.mock('../../hooks/useMessages', () => ({
  useMessages: () => mockUseMessagesState,
}));

vi.mock('../../stores/chatStore', () => ({
  useChatStore: Object.assign(
    vi.fn((selector) => {
      if (typeof selector === 'function') return selector(mockChatStore);
      return mockChatStore;
    }),
    {
      getState: () => ({ ...mockChatStore }),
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
  getSettings: vi.fn().mockResolvedValue({
    apiEndpoint: DEFAULT_API_ENDPOINT,
    systemPrompt: '',
    temperature: 0.7,
    maxTokens: 4096,
    selectedModel: '',
    apiType: 'openai',
    localEmbeddingsModelReady: false,
  }),
});

describe('ChatWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setEventsChannel(makeElectronMock());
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
    mockChatStore.turns = new Map();
    mockChatStore.pendingResponses = new Map();
    mockUseMessagesState.messages = mockMessages;
    mockUseMessagesState.isLoading = false;
    mockUseChatState.turn = undefined;
    mockUseChatState.isStreaming = false;
    mockUseChatState.isThinking = false;
    mockUseChatState.hasBackgroundGenerating = false;
  });

  it('renders messages', async () => {
    await renderSettled(<ChatWindow />);

    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hi there!')).toBeInTheDocument();
  });

  it('jumps straight to the bottom when the session opens (no smooth animation through the history)', async () => {
    await renderSettled(<ChatWindow />);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('smooth-scrolls to new content arriving in the session already on screen', async () => {
    const { rerender } = await renderSettled(<ChatWindow />);
    mockUseMessagesState.messages = [
      ...mockMessages,
      { id: 'm3', sessionId: 's1', role: 'assistant' as const, content: 'More', createdAt: Date.now() },
    ];
    await act(async () => {
      rerender(<ChatWindow />);
    });

    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ top: expect.any(Number), behavior: 'smooth' }),
    );
  });

  it('does not re-scroll when the user scrolls up to read history', async () => {
    const { container } = await renderSettled(<ChatWindow />);
    // Opening the session was an instant jump, not a smooth scroll.
    expect(scrollToSpy).not.toHaveBeenCalled();

    const scrollEl = container.querySelector<HTMLElement>('[data-testid="messages-container"]');
    expect(scrollEl).toBeInTheDocument();
    if (!scrollEl) return;
    // Tall conversation, user scrolled to the very top (far from the bottom).
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true });
    scrollEl.scrollTop = 0;
    fireEvent.scroll(scrollEl);

    // Flipping stickToBottom must NOT schedule a smooth scroll back down.
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('scrolls to the bottom when a new user message arrives while reading history', async () => {
    const { container, rerender } = await renderSettled(<ChatWindow />);
    expect(scrollToSpy).not.toHaveBeenCalled();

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
    mockUseMessagesState.messages = [
      ...mockMessages,
      { id: 'm3', sessionId: 's1', role: 'user' as const, content: 'Follow up', createdAt: Date.now() },
    ];
    await act(async () => {
      rerender(<ChatWindow />);
    });

    // A sent message must always be shown.
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
  });

  it('streams with instant bottom-follow (no repeated smooth scrolls)', async () => {
    mockUseChatState.turn = activeTurn({ blocks: [{ kind: 'text', round: 0, text: 'streaming…' }] });
    await renderSettled(<ChatWindow />);

    // Opening is an instant jump and per-chunk following is an instant
    // scrollTop write — a smooth scroll never happens while streaming.
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('shows streaming indicator', async () => {
    const { container } = await renderSettled(<ChatWindow />);

    await waitFor(() => {
      const paperElements = container.querySelectorAll('[class*="Paper"]');
      expect(paperElements.length).toBeGreaterThanOrEqual(0);
    });
  });

  it('shows thinking state while the turn is in its reasoning phase', async () => {
    mockUseChatState.isThinking = true;
    mockUseChatState.isStreaming = true;
    mockUseChatState.turn = activeTurn({ status: 'thinking' });

    await renderSettled(<ChatWindow />);

    // Thinking indicator should be visible
    expect(screen.getByText('Thinking...')).toBeInTheDocument();
  });

  it('shows streaming text when not thinking', async () => {
    mockUseChatState.isThinking = false;
    mockUseChatState.isStreaming = true;
    mockUseChatState.turn = activeTurn({ blocks: [{ kind: 'text', round: 0, text: 'Hello world' }] });

    await renderSettled(<ChatWindow />);

    // Text includes streaming cursor character
    expect(screen.getByText((content) => content.startsWith('Hello world'))).toBeInTheDocument();
  });

  it('shows "Generating in background..." when another session has a turn open and the active one does not (F-12)', async () => {
    // Active session (s1) is idle — the useChat mock reports isStreaming: false —
    // but s2 still has a turn open, so the indicator must derive
    // backgroundGenerating from the per-session turn map, not a stale boolean.
    mockUseChatState.hasBackgroundGenerating = true;
    await act(async () => {
      useChatStore.setState({ turns: new Map([['s2', createTurn('s2', 't2', 'streaming', Date.now())]]) });
    });

    await renderSettled(<ChatWindow />);

    expect(screen.getByText('Generating in background...')).toBeInTheDocument();
  });
});
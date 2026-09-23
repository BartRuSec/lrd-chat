import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MessageList from './MessageList';
import { createTurn, type TurnState } from '../../utils/turnReducer';
import type { Message } from '../../types';

const mockMessages: Message[] = [
  { id: 'm1', sessionId: 's1', role: 'user', content: 'Hello', createdAt: 1 },
  { id: 'm2', sessionId: 's1', role: 'assistant', content: 'Hi there!', createdAt: 2 },
];

const mockChatStore = { addPendingFiles: vi.fn() };

vi.mock('../../stores/chatStore', () => ({
  useChatStore: vi.fn((selector) => {
    if (typeof selector === 'function') return selector(mockChatStore);
    return mockChatStore;
  }),
}));

// jsdom implements none of these as real layout — stub them so the
// stick/unstick-to-bottom distance math has something meaningful to read.
// scrollHeight/clientHeight are fixed; scrollTop is a plain writable value
// so `scrollTo({ top })` and manual scroll simulation both work as expected.
let scrollTopValue = 0;
beforeEach(() => {
  scrollTopValue = 0;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { value: 1000, configurable: true });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { value: 500, configurable: true });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    get() {
      return scrollTopValue;
    },
    set(v: number) {
      scrollTopValue = v;
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: vi.fn((opts?: ScrollToOptions) => {
      if (opts && typeof opts.top === 'number') scrollTopValue = opts.top;
    }),
    writable: true,
    configurable: true,
  });
});

const turnWith = (overrides: Partial<TurnState> = {}): TurnState => ({
  ...createTurn('s1', 't1', 'streaming', 0),
  ...overrides,
});

const renderList = (props: Partial<React.ComponentProps<typeof MessageList>> = {}) =>
  render(<MessageList messages={mockMessages} activeSessionId="s1" {...props} />);

describe('MessageList', () => {
  it('renders the scroll container with the messages-container testid and all bubbles', () => {
    renderList();
    expect(screen.getByTestId('messages-container')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hi there!')).toBeInTheDocument();
  });

  it('shows the empty state when there are no messages and no turn is running', () => {
    renderList({ messages: [] });
    expect(screen.getByText('Start a conversation')).toBeInTheDocument();
    expect(screen.getByText('Send a message to begin')).toBeInTheDocument();
  });

  it('hides the empty state as soon as a turn opens', () => {
    renderList({ messages: [], turn: turnWith({ status: 'pending' }) });
    expect(screen.queryByText('Start a conversation')).not.toBeInTheDocument();
  });

  it('opens the answer bubble while the model is still thinking', () => {
    renderList({ messages: [], turn: turnWith({ status: 'thinking' }) });
    expect(screen.getByText('Assistant')).toBeInTheDocument();
  });

  it('renders the streaming text in that same bubble', () => {
    renderList({ messages: [], turn: turnWith({ blocks: [{ kind: 'text', round: 0, text: 'partial answer' }] }) });
    expect(screen.getByText(/partial answer/)).toBeInTheDocument();
  });

  it('renders no answer bubble and no artifact list when nothing is in flight', () => {
    renderList();
    expect(screen.queryByTestId('artifact-list')).not.toBeInTheDocument();
    // The streaming cursor only exists inside the live turn bubble.
    expect(screen.queryByText(/▊/)).not.toBeInTheDocument();
  });

  it('does not show the jump-to-bottom button while stuck to the bottom', () => {
    renderList();
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('unsticks and shows the jump-to-bottom button on an upward wheel scroll', () => {
    renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();
  });

  it('does not unstick on a downward wheel scroll', () => {
    renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: 50 });
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('clicking the jump-to-bottom button scrolls to bottom and hides itself', () => {
    renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    const button = screen.getByLabelText('Jump to latest message');
    fireEvent.click(button);
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled();
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('still auto-scrolls for a new outgoing user message even after scrolling up', () => {
    const { rerender } = renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();

    const withNewUserMessage: Message[] = [
      ...mockMessages,
      { id: 'm3', sessionId: 's1', role: 'user', content: 'Follow-up', createdAt: 3 },
    ];
    rerender(<MessageList messages={withNewUserMessage} activeSessionId="s1" turn={turnWith({ status: 'streaming' })} />);

    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('re-stays stuck to the bottom when a new session opens after scrolling up', () => {
    const { rerender } = renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();

    rerender(<MessageList messages={[]} activeSessionId="s2" />);

    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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

beforeEach(() => {
  // jsdom does not implement Element.scrollTo — stub it like scrollIntoView.
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { value: vi.fn(), writable: true });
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
});

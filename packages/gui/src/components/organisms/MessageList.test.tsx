import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import MessageList from './MessageList';
import type { Message, ArtifactEvent } from '../../types';

const mockMessages: Message[] = [
  { id: 'm1', sessionId: 's1', role: 'user', content: 'Hello', createdAt: 1 },
  { id: 'm2', sessionId: 's1', role: 'assistant', content: 'Hi there!', createdAt: 2 },
];

const mockChatStore = {
  toolCalls: [],
  artifacts: [] as ArtifactEvent[],
  addPendingFiles: vi.fn(),
};

vi.mock('../../stores/chatStore', () => ({
  useChatStore: vi.fn((selector) => {
    if (typeof selector === 'function') return selector(mockChatStore);
    return mockChatStore;
  }),
}));

beforeEach(() => {
  // jsdom does not implement Element.scrollTo — stub it like scrollIntoView.
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: vi.fn(),
    writable: true,
  });
});

const renderList = (props: Partial<React.ComponentProps<typeof MessageList>> = {}) =>
  render(
    <MessageList
      messages={mockMessages}
      isLoading={false}
      isThinking={false}
      streamingText=""
      activeSessionId="s1"
      {...props}
    />,
  );

describe('MessageList', () => {
  it('renders the scroll container with the messages-container testid and all bubbles', () => {
    renderList();
    expect(screen.getByTestId('messages-container')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hi there!')).toBeInTheDocument();
  });

  it('shows the empty state when there are no messages and nothing is loading', () => {
    renderList({ messages: [] });
    expect(screen.getByText('Start a conversation')).toBeInTheDocument();
    expect(screen.getByText('Send a message to begin')).toBeInTheDocument();
  });

  it('hides the empty state while loading (messages=[] && isLoading=true)', () => {
    renderList({ messages: [], isLoading: true });
    expect(screen.queryByText('Start a conversation')).not.toBeInTheDocument();
  });

  it('renders the thinking bubble (assistant chip) while thinking', () => {
    renderList({ messages: [], isThinking: true });
    expect(screen.getByText('Assistant')).toBeInTheDocument();
  });

  it('renders the streaming text in a bubble', () => {
    renderList({ messages: [], streamingText: 'partial answer' });
    expect(screen.getByText(/partial answer/)).toBeInTheDocument();
  });

  it('renders no tool chips / artifact list while the store is empty', () => {
    renderList();
    expect(screen.queryByTestId('artifact-list')).not.toBeInTheDocument();
  });
});

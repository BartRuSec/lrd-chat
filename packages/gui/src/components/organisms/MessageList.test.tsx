import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import MessageList from './MessageList';
import { createTurn, type TurnState } from '../../utils/turnReducer';
import type { Message, SettingsSnapshot } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';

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

const mockMessages: Message[] = [
  { id: 'm1', sessionId: 's1', role: 'user', content: 'Hello', createdAt: 1 },
  { id: 'm2', sessionId: 's1', role: 'assistant', content: 'Hi there!', createdAt: 2 },
];

const mockChatStore = { addPendingFiles: vi.fn(), turns: new Map(), revertToMessage: vi.fn() };

vi.mock('../../stores/chatStore', () => ({
  useChatStore: vi.fn((selector) => {
    if (typeof selector === 'function') return selector(mockChatStore);
    return mockChatStore;
  }),
}));

// jsdom implements none of these as real layout — stub them so the
// stick/unstick-to-bottom distance math has something meaningful to read.
// scrollHeight/clientHeight are mutable (tests can grow content mid-stream,
// or shrink it to a non-overflowing size); scrollTop clamps like a real
// browser's, so `scrollTo({ top })` and manual scroll simulation both behave
// as expected.
let scrollTopValue = 0;
let scrollHeightValue = 1000;
let clientHeightValue = 500;
beforeEach(async () => {
  setEventsChannel({ getSettings: vi.fn().mockResolvedValue(settingsSnapshot()) });
  scrollTopValue = 0;
  scrollHeightValue = 1000;
  clientHeightValue = 500;
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    get() {
      return scrollHeightValue;
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    get() {
      return clientHeightValue;
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    get() {
      return scrollTopValue;
    },
    set(v: number) {
      scrollTopValue = Math.max(0, Math.min(v, scrollHeightValue - clientHeightValue));
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    value: vi.fn((opts?: ScrollToOptions) => {
      if (opts && typeof opts.top === 'number') {
        scrollTopValue = Math.max(0, Math.min(opts.top, scrollHeightValue - clientHeightValue));
      }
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
  renderSettled(<MessageList messages={mockMessages} activeSessionId="s1" {...props} />);

describe('MessageList', () => {
  it('renders the scroll container with the messages-container testid and all bubbles', async () => {
    await renderList();
    expect(screen.getByTestId('messages-container')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('Hi there!')).toBeInTheDocument();
  });

  it('shows the empty state when there are no messages and no turn is running', async () => {
    await renderList({ messages: [] });
    expect(screen.getByText('Start a conversation')).toBeInTheDocument();
    expect(screen.getByText('Send a message to begin')).toBeInTheDocument();
  });

  it('hides the empty state as soon as a turn opens', async () => {
    await renderList({ messages: [], turn: turnWith({ status: 'pending' }) });
    expect(screen.queryByText('Start a conversation')).not.toBeInTheDocument();
  });

  it('opens the answer bubble while the model is still thinking', async () => {
    await renderList({ messages: [], turn: turnWith({ status: 'thinking' }) });
    expect(screen.getByText('Assistant')).toBeInTheDocument();
  });

  it('renders the streaming text in that same bubble', async () => {
    await renderList({ messages: [], turn: turnWith({ blocks: [{ kind: 'text', round: 0, text: 'partial answer' }] }) });
    expect(screen.getByText(/partial answer/)).toBeInTheDocument();
  });

  it('renders no answer bubble and no artifact list when nothing is in flight', async () => {
    await renderList();
    expect(screen.queryByTestId('artifact-list')).not.toBeInTheDocument();
    // The streaming cursor only exists inside the live turn bubble.
    expect(screen.queryByText(/▊/)).not.toBeInTheDocument();
  });

  it('does not show the jump-to-bottom button while stuck to the bottom', async () => {
    await renderList();
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('unsticks and shows the jump-to-bottom button on an upward wheel scroll', async () => {
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();
  });

  it('does not unstick on a downward wheel scroll', async () => {
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: 50 });
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('clicking the jump-to-bottom button scrolls to bottom and hides itself', async () => {
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    const button = screen.getByLabelText('Jump to latest message');
    fireEvent.click(button);
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalled();
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('still auto-scrolls for a new outgoing user message even after scrolling up', async () => {
    const { rerender } = await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();

    const withNewUserMessage: Message[] = [
      ...mockMessages,
      { id: 'm3', sessionId: 's1', role: 'user', content: 'Follow-up', createdAt: 3 },
    ];
    await act(async () => {
      rerender(<MessageList messages={withNewUserMessage} activeSessionId="s1" turn={turnWith({ status: 'streaming' })} />);
    });

    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('re-stays stuck to the bottom when a new session opens after scrolling up', async () => {
    const { rerender } = await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();

    rerender(<MessageList messages={[]} activeSessionId="s2" />);

    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('never shows the jump-to-bottom button when the content does not overflow', async () => {
    // Content fits within the viewport — nothing to scroll to.
    scrollHeightValue = 500;
    clientHeightValue = 500;
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    fireEvent.wheel(screen.getByTestId('messages-container'), { deltaY: -50 });
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('stays stuck to the bottom when content grows past the last auto-scroll before the scroll event lands', async () => {
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    const container = screen.getByTestId('messages-container');
    // The streaming effect just auto-scrolled to the current bottom (1000/500 → scrollTop 500).
    // Simulate another chunk growing the content BEFORE that scroll event is processed.
    scrollHeightValue = 1100;
    fireEvent.scroll(container);
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('still detects a genuine scrollbar-drag-away during active streaming', async () => {
    await renderList({ turn: turnWith({ status: 'streaming' }) });
    const container = screen.getByTestId('messages-container');
    // Let the mount's own programmatic scroll(s) resolve naturally first.
    fireEvent.scroll(container);
    // No new content since — a scroll event now reflects a real user action.
    fireEvent.scroll(container, { target: { scrollTop: 0 } });
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();
  });
});

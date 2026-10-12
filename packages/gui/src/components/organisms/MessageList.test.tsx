import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import MessageList from './MessageList';
import { createTurn, type TurnState } from '@lrd-chat/shared/turn';
import type { Message } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';
import { settingsSnapshot } from '../../test/settingsSnapshot';
import { getScrollPosition, setScrollPosition } from '../../utils/scrollMemory';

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
  localStorage.clear();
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

describe('MessageList — reading position memory', () => {
  it('reopens a session where the user was reading (not at the bottom)', async () => {
    setScrollPosition('s1', 120);
    await renderList();

    expect(scrollTopValue).toBe(120);
    // Not following the bottom → the jump button is offered.
    expect(screen.getByLabelText('Jump to latest message')).toBeInTheDocument();
  });

  it('opens at the bottom when nothing was saved', async () => {
    await renderList();
    expect(screen.queryByLabelText('Jump to latest message')).not.toBeInTheDocument();
  });

  it('saves the position after the user scrolls up, and clears it when they return to the bottom', async () => {
    vi.useFakeTimers();
    try {
      await renderList();
      const container = screen.getByTestId('messages-container');

      fireEvent.wheel(container, { deltaY: -50 }); // the user takes over from our own scrolling
      scrollTopValue = 200;
      fireEvent.scroll(container);
      act(() => { vi.advanceTimersByTime(200); });
      expect(getScrollPosition('s1')).toBe(200);

      scrollTopValue = 500; // bottom
      fireEvent.scroll(container);
      act(() => { vi.advanceTimersByTime(200); });
      expect(getScrollPosition('s1')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not restore from (or apply to) another session\'s rows while a switch is still loading', async () => {
    setScrollPosition('s2', 300);
    const { rerender } = await renderList();
    // Switched to s2 but its rows have not arrived yet: s1's rows must not trigger s2's restore.
    rerender(<MessageList messages={mockMessages} activeSessionId="s2" />);
    expect(scrollTopValue).not.toBe(300);
  });
});

describe('MessageList — opening a session', () => {
  const smoothScrolls = () =>
    vi.mocked(HTMLElement.prototype.scrollTo).mock.calls.filter((c) => (c[0] as ScrollToOptions | undefined)?.behavior === 'smooth');

  it('jumps straight to the bottom instead of animating through the history', async () => {
    vi.mocked(HTMLElement.prototype.scrollTo).mockClear();
    await renderList();

    expect(scrollTopValue).toBe(500); // at the bottom
    expect(smoothScrolls()).toHaveLength(0);
  });

  it('still animates for new content arriving in the session already on screen', async () => {
    const { rerender } = await renderList();
    vi.mocked(HTMLElement.prototype.scrollTo).mockClear();

    rerender(
      <MessageList
        messages={[...mockMessages, { id: 'm3', sessionId: 's1', role: 'assistant', content: 'More', createdAt: 3 }]}
        activeSessionId="s1"
      />,
    );
    expect(smoothScrolls().length).toBeGreaterThan(0);
  });

  it('jumps (no animation) when switching to another session, too', async () => {
    const { rerender } = await renderList();
    vi.mocked(HTMLElement.prototype.scrollTo).mockClear();

    rerender(
      <MessageList messages={[{ id: 'n1', sessionId: 's2', role: 'user', content: 'Other', createdAt: 1 }]} activeSessionId="s2" />,
    );
    expect(smoothScrolls()).toHaveLength(0);
    expect(scrollTopValue).toBe(500);
  });
});


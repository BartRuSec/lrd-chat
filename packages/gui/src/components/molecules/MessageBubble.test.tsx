import { describe, it, expect, beforeEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderSettled } from '../../test/renderSettled';
import MessageBubble from './MessageBubble';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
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
import { useChatStore } from '../../stores/chatStore';
import { useUiStore } from '../../stores/uiStore';
import { createTurn } from '../../utils/turnReducer';
import type { Message } from '../../types';

const createMessage = (overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  sessionId: 's1',
  role: 'user',
  content: 'Hello world',
  createdAt: 1700000000000,
  ...overrides,
});

// Captured once, before any test replaces it with a spy, so it can be
// restored — the channel mock's rejected `deleteMessagesFrom` is what makes
// the REAL action fail-and-toast, not something the Cancel/Confirm tests
// should depend on to prove whether the action ran.
const realRevertToMessage = useChatStore.getState().revertToMessage;

describe('MessageBubble', () => {
  beforeEach(() => {
    // Real stores — a prior test's leftover toast, in-flight turn, or
    // revertToMessage spy must not leak into the next test's assertions.
    useUiStore.setState({ toasts: [] });
    useChatStore.setState({ turns: new Map(), composerDraft: null, revertToMessage: realRevertToMessage });
    setEventsChannel({
      getSettings: vi.fn().mockResolvedValue(settingsSnapshot()),
      deleteMessagesFrom: vi.fn().mockRejectedValue(new Error('backend unavailable')),
    });
  });

  it('user messages have correct styling (blue background)', async () => {
    const message = createMessage({ role: 'user', content: 'User message' });
    const { container } = await renderSettled(<MessageBubble message={message} />);

    const paper = container.querySelector('.MuiPaper-root');
    expect(paper).toHaveStyle({ backgroundColor: 'primary.main' });
    expect(paper).toHaveStyle({ color: '#fff' });

    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('User message')).toBeInTheDocument();
  });

  it('assistant messages use the active theme surface and text colors', async () => {
    const message = createMessage({ role: 'assistant', content: 'Assistant reply' });
    const { container } = await renderSettled(<MessageBubble message={message} />);

    const paper = container.querySelector('.MuiPaper-root');
    expect(paper).toHaveStyle({ backgroundColor: 'background.default' });
    expect(paper).toHaveStyle({ color: 'rgba(0, 0, 0, 0.87)' });

    expect(screen.getByText('Assistant')).toBeInTheDocument();
    expect(screen.getByText('Assistant reply')).toBeInTheDocument();
  });

  it('assistant messages fill the available width', async () => {
    const message = createMessage({ role: 'assistant', content: 'Full width reply' });
    const { container } = await renderSettled(<MessageBubble message={message} />);

    expect(container.querySelector('.MuiPaper-root')).toHaveStyle({
      display: 'block',
      width: '100%',
      maxWidth: '100%',
    });
  });

  it('content renders correctly', async () => {
    const message = createMessage({ content: 'Some message content' });
    await renderSettled(<MessageBubble message={message} />);

    expect(screen.getByText('Some message content')).toBeInTheDocument();
  });

  // The streaming cursor moved to `AssistantTurn` — MessageBubble only ever
  // renders persisted history now, which is never mid-stream.

  it('handles null createdAt without showing Invalid Date', async () => {
    const message = createMessage({ createdAt: undefined });
    await renderSettled(<MessageBubble message={message} />);

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    // Should not contain "Invalid Date"
    expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  });

  it('handles 0 createdAt without showing Invalid Date', async () => {
    const message = createMessage({ createdAt: 0 });
    await renderSettled(<MessageBubble message={message} />);

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  });

  it('system messages render as a centered caption without a bubble or role chip', async () => {
    const message = createMessage({ role: 'system', content: '⏹ Generation stopped' });
    const { container } = await renderSettled(<MessageBubble message={message} />);

    // No Paper (bubble) for system messages
    expect(container.querySelector('.MuiPaper-root')).not.toBeInTheDocument();
    // No role chip
    expect(screen.queryByText('You')).not.toBeInTheDocument();
    expect(screen.queryByText('Assistant')).not.toBeInTheDocument();
    // The content is shown as a muted caption
    const caption = screen.getByText('⏹ Generation stopped');
    expect(caption).toBeInTheDocument();
    expect(caption).toHaveClass('MuiTypography-caption');
  });

  it('assistant messages show the per-request model in the header', async () => {
    const message = createMessage({ role: 'assistant', content: 'Reply', model: 'served-model' });
    await renderSettled(<MessageBubble message={message} />);

    expect(screen.getByText('served-model')).toBeInTheDocument();
    expect(screen.queryByText('Assistant')).not.toBeInTheDocument();
  });

  it('assistant messages without a model fall back to the configured model', async () => {
    setEventsChannel({ getSettings: vi.fn().mockResolvedValue(settingsSnapshot({ selectedModel: 'configured-model' })) });
    const message = createMessage({ role: 'assistant', content: 'Reply' });
    await renderSettled(<MessageBubble message={message} />);

    await waitFor(() => expect(screen.getByText('configured-model')).toBeInTheDocument());
    expect(screen.queryByText('Assistant')).not.toBeInTheDocument();
  });

  it('assistant messages without a model or configured model fall back to Assistant', async () => {
    setEventsChannel({ getSettings: vi.fn().mockResolvedValue(settingsSnapshot({ selectedModel: '' })) });
    const message = createMessage({ role: 'assistant', content: 'Reply' });
    await renderSettled(<MessageBubble message={message} />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByText('Assistant')).toBeInTheDocument();
  });

  describe('Revert confirmation', () => {
    it('clicking the Revert icon opens a confirmation dialog without touching the message yet', async () => {
      const message = createMessage({ role: 'user', content: 'Delete me onward' });
      await renderSettled(<MessageBubble message={message} />);

      fireEvent.click(screen.getByLabelText('Revert to here'));

      expect(screen.getByText('Revert to here?')).toBeInTheDocument();
      // No electron in jsdom — if revertToMessage had already run, this
      // would be a non-empty failure toast (see the confirm test below).
      expect(useUiStore.getState().toasts).toHaveLength(0);
    });

    it('Cancel closes the dialog and never calls revertToMessage', async () => {
      // Asserted on the action itself, not on a toast's absence — the
      // latter would only prove anything by coincidence of `window.electron`
      // being undefined in this test file (see `realRevertToMessage` above).
      const revert = vi.fn();
      useChatStore.setState({ revertToMessage: revert });
      const message = createMessage({ role: 'user', content: 'Delete me onward' });
      await renderSettled(<MessageBubble message={message} />);

      fireEvent.click(screen.getByLabelText('Revert to here'));
      fireEvent.click(screen.getByText('Cancel'));

      // MUI's Dialog unmounts its content after its close transition, which
      // does not resolve synchronously in jsdom.
      await waitFor(() => expect(screen.queryByText('Revert to here?')).not.toBeInTheDocument());
      expect(revert).not.toHaveBeenCalled();
    });

    it('confirming calls revertToMessage with this message and closes the dialog', async () => {
      const revert = vi.fn();
      useChatStore.setState({ revertToMessage: revert });
      const message = createMessage({ role: 'user', content: 'Delete me onward' });
      await renderSettled(<MessageBubble message={message} />);

      fireEvent.click(screen.getByLabelText('Revert to here'));
      fireEvent.click(screen.getByTestId('confirm-revert'));

      await waitFor(() => expect(screen.queryByText('Revert to here?')).not.toBeInTheDocument());
      expect(revert).toHaveBeenCalledWith(message);
    });

    it('confirming against the REAL action fails (the channel rejects), proving the wiring (not the spy) actually runs', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const message = createMessage({ role: 'user', content: 'Delete me onward' });
      await renderSettled(<MessageBubble message={message} />);

      fireEvent.click(screen.getByLabelText('Revert to here'));
      fireEvent.click(screen.getByTestId('confirm-revert'));

      await waitFor(() => {
        expect(useUiStore.getState().toasts).toHaveLength(1);
      });
      expect(useUiStore.getState().toasts[0]).toMatchObject({ severity: 'error', message: 'Failed to revert' });
      expect(consoleError).toHaveBeenCalledWith('Failed to revert:', expect.any(Error));
      consoleError.mockRestore();
    });

    it('the Revert icon is disabled (and opens no dialog) while the session has an active turn', async () => {
      const message = createMessage({ role: 'user', sessionId: 's-streaming', content: 'x' });
      useChatStore.setState({ turns: new Map([['s-streaming', createTurn('s-streaming', 't1', 'streaming', Date.now())]]) });
      await renderSettled(<MessageBubble message={message} />);

      const button = screen.getByLabelText('Revert to here');
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(screen.queryByText('Revert to here?')).not.toBeInTheDocument();
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, createEvent, waitFor, act } from '@testing-library/react';
import ChatInput from './ChatInput';
import { useChatStore } from '../../stores/chatStore';
import { setEventsChannel } from '../../test/eventsChannel';
import { create } from 'zustand';
import { FAILED_MARKER } from '@lrd-chat/shared/constants';
import type { Message } from '../../types';

const mockSendMessage = vi.fn(() => Promise.resolve());
const mockStopGeneration = vi.fn();

const mockChat = {
  sendMessage: mockSendMessage,
  stopGeneration: mockStopGeneration,
};

const mockSessionStore = {
  activeSessionId: 's1',
};

// A real (tiny) zustand store so `update` notifies subscribers and the
// component re-renders on a settings change — mirroring the real settings
// store. A plain mutated object would not notify, which only worked while
// ChatInput was un-memoized and tests relied on `rerender` to flush.
interface MockSettingsState {
  reasoningControlEnabled: boolean;
  reasoningEnabled: boolean;
  updateSetting: (key: string, value: unknown) => void;
}

const useMockSettings = create<MockSettingsState>((set) => ({
  reasoningControlEnabled: false,
  reasoningEnabled: true,
  updateSetting: (key, value) => set({ [key]: value } as Partial<MockSettingsState>),
}));

setEventsChannel({ getPathForFile: () => '' });

vi.mock('../../hooks/useChat', () => ({
  useChat: () => mockChat,
}));

let mockMessages: Message[] = [];
vi.mock('../../hooks/useMessages', () => ({
  useMessages: () => ({ messages: mockMessages, isLoading: false }),
}));

vi.mock('../../hooks/useSettings', () => ({
  useSettings: () => {
    const s = useMockSettings();
    return { settings: s, update: s.updateSetting };
  },
}));

vi.mock('../../stores/sessionStore', () => ({
  useSessionStore: vi.fn((selector) => {
    if (typeof selector === 'function') return selector(mockSessionStore);
    return mockSessionStore;
  }),
}));

describe('ChatInput', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMessages = [];
    useMockSettings.setState({ reasoningControlEnabled: false, reasoningEnabled: true });
    // Real chatStore — a prior test's unsent pending files (the chip-removal
    // tests never click Send, so `clearPendingFiles` never fires) must not
    // leak into a later test's send assertion.
    useChatStore.getState().clearPendingFiles();
    useChatStore.setState({ composerDraft: null });
  });

  it('submit on button click', async () => {
    const { container } = render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Hello' } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    expect(sendButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith('Hello', undefined, undefined);
    });
  });

  it('sends selected file as FileData alongside the message', async () => {
    const { container } = render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'With file' } });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new TextEncoder().encode('file-content')], 'note.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        'With file',
        [
          expect.objectContaining({
            name: 'note.txt',
            mimeType: 'text/plain',
            data: expect.any(Uint8Array),
          }),
        ],
        undefined,
      );
    });
  });

  it('sends an attachment with no typed message', async () => {
    const { container } = render(<ChatInput />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new TextEncoder().encode('%PDF-1.4')], 'doc.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(sendButton!.disabled).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        '',
        [expect.objectContaining({ name: 'doc.pdf', mimeType: 'application/pdf' })],
        undefined,
      );
    });
  });

  it('infers the mime type from the extension when the browser reports none', async () => {
    const { container } = render(<ChatInput />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    // Chromium leaves File.type empty for .md, which used to make it a binary.
    const file = new File([new TextEncoder().encode('# Title')], 'readme.md', { type: '' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        '',
        [expect.objectContaining({ name: 'readme.md', mimeType: 'text/markdown' })],
        undefined,
      );
    });
  });

  it('sends multiple selected files as FileData[] alongside the message', async () => {
    const { container } = render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Two files' } });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput.multiple).toBe(true);

    const file1 = new File([new TextEncoder().encode('one')], 'one.png', { type: 'image/png' });
    const file2 = new File([new TextEncoder().encode('two')], 'two.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file1, file2] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        'Two files',
        [
          expect.objectContaining({ name: 'one.png', mimeType: 'image/png', data: expect.any(Uint8Array) }),
          expect.objectContaining({ name: 'two.txt', mimeType: 'text/plain', data: expect.any(Uint8Array) }),
        ],
        undefined,
      );
    });
  });

  it('removes a single file chip without affecting the others', async () => {
    const { container } = render(<ChatInput />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file1 = new File([new TextEncoder().encode('one')], 'one.png', { type: 'image/png' });
    const file2 = new File([new TextEncoder().encode('two')], 'two.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file1, file2] } });

    expect(screen.getByText('one.png')).toBeInTheDocument();
    expect(screen.getByText('two.txt')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Remove one.png'));

    expect(screen.queryByText('one.png')).not.toBeInTheDocument();
    expect(screen.getByText('two.txt')).toBeInTheDocument();
  });

  it('removes a file chip through an icon button, not a text label', () => {
    const { container } = render(<ChatInput />);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new TextEncoder().encode('one')], 'one.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const removeButton = screen.getByLabelText('Remove one.png');
    expect(removeButton).not.toHaveTextContent('Close');
    expect(removeButton.querySelector('[data-testid="CloseIcon"]')).toBeInTheDocument();
  });

  it('file upload trigger works', () => {
    const { container } = render(<ChatInput />);

    const attachIcon = container.querySelector('[data-testid="AttachFileIcon"]');
    const attachButton = attachIcon?.closest('button');
    expect(attachButton).toBeInTheDocument();
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(attachButton!);
  });

  it('textarea accepts input', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Test message' } });

    expect(textarea).toHaveValue('Test message');
  });

  it('renders Stop button when isStreaming=true', () => {
    const { container } = render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const stopButton = container.querySelector('[aria-label="Stop generating"]');
    expect(stopButton).toBeInTheDocument();
  });

  it('renders Send button when isStreaming=false', () => {
    const { container } = render(<ChatInput />);

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    expect(sendButton).toBeInTheDocument();
  });

  it('Send button disabled when isStreaming=true', () => {
    const { container } = render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    // When isStreaming=true, the Send button is replaced by the Stop button
    // Verify Stop button is present instead
    const stopButton = container.querySelector('[aria-label="Stop generating"]');
    expect(stopButton).toBeInTheDocument();
    // Verify no Send button is rendered
    const sendIcon = container.querySelector('[data-testid="SendIcon"]');
    expect(sendIcon).not.toBeInTheDocument();
  });

  it('textarea stays enabled and accepts input when isStreaming=true', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const textarea = screen.getByPlaceholderText('Generating...');
    expect(textarea).not.toHaveAttribute('disabled');
    fireEvent.change(textarea, { target: { value: 'Queued while generating' } });
    expect(textarea).toHaveValue('Queued while generating');
  });

  it('Enter does not send when isStreaming=true', async () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const textarea = screen.getByPlaceholderText('Generating...');
    fireEvent.change(textarea, { target: { value: 'Should not send' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  it('Stop button has aria-label="Stop generating"', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const stopButton = screen.getByLabelText('Stop generating');
    expect(stopButton).toBeInTheDocument();
  });

  it('onStop callback called when stop button clicked', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const stopButton = screen.getByLabelText('Stop generating');
    fireEvent.click(stopButton);

    expect(mockStopGeneration).toHaveBeenCalled();
  });

  it('placeholder changes to "Generating..." when isStreaming', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const textarea = screen.getByPlaceholderText('Generating...');
    expect(textarea).toBeInTheDocument();
  });

  it('hides the reasoning toggle when reasoningControlEnabled is false', () => {
    useMockSettings.setState({ reasoningControlEnabled: false });
    const { container } = render(<ChatInput />);

    expect(container.querySelector('[data-testid="LightbulbIcon"]')).not.toBeInTheDocument();
    expect(container.querySelector('[data-testid="LightbulbOutlinedIcon"]')).not.toBeInTheDocument();
  });

  it('shows the reasoning toggle, defaulting to on, when reasoningControlEnabled is true', async () => {
    useMockSettings.setState({ reasoningControlEnabled: true });
    const { container } = render(<ChatInput />);

    expect(screen.getByLabelText('Reasoning on (click to turn off)')).toBeInTheDocument();
    expect(container.querySelector('[data-testid="LightbulbIcon"]')).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith('Hello', undefined, true);
    });
  });

  it('pasting an image with no typed text stages it and sends it as FileData', async () => {
    const { container } = render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    const file = new File([new TextEncoder().encode('png-bytes')], 'image.png', { type: 'image/png' });
    const item = { kind: 'file', type: 'image/png', getAsFile: () => file };
    fireEvent.paste(textarea, { clipboardData: { items: [item] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        '',
        [expect.objectContaining({ name: 'image.png', mimeType: 'image/png' })],
        undefined,
      );
    });
  });

  it('pasting plain text does not stage a file and does not block default paste', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    const item = { kind: 'string', type: 'text/plain', getAsFile: () => null };
    const event = createEvent.paste(textarea, { clipboardData: { items: [item] } });
    fireEvent(textarea, event);

    expect(event.defaultPrevented).toBe(false);
    expect(useChatStore.getState().pendingFiles).toHaveLength(0);
  });

  it('a file item whose getAsFile() returns null stages nothing and does not crash', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    const item = { kind: 'file', type: 'image/png', getAsFile: () => null };
    const event = createEvent.paste(textarea, { clipboardData: { items: [item] } });
    fireEvent(textarea, event);

    expect(event.defaultPrevented).toBe(false);
    expect(useChatStore.getState().pendingFiles).toHaveLength(0);
  });

  it('ignores pasted files while streaming', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const textarea = screen.getByPlaceholderText('Generating...');
    const file = new File([new TextEncoder().encode('png-bytes')], 'image.png', { type: 'image/png' });
    const item = { kind: 'file', type: 'image/png', getAsFile: () => file };
    fireEvent.paste(textarea, { clipboardData: { items: [item] } });

    expect(useChatStore.getState().pendingFiles).toHaveLength(0);
  });

  it('mixed file and text paste still stages the file and blocks default paste', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    const file = new File([new TextEncoder().encode('png-bytes')], 'image.png', { type: 'image/png' });
    const fileItem = { kind: 'file', type: 'image/png', getAsFile: () => file };
    const textItem = { kind: 'string', type: 'text/plain', getAsFile: () => null };
    const event = createEvent.paste(textarea, { clipboardData: { items: [fileItem, textItem] } });
    fireEvent(textarea, event);

    expect(event.defaultPrevented).toBe(true);
    expect(useChatStore.getState().pendingFiles).toHaveLength(1);
    expect(useChatStore.getState().pendingFiles[0].name).toBe('image.png');
  });

  it('dropping a file with no typed text stages it and sends it as FileData', async () => {
    const { container } = render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    const file = new File([new TextEncoder().encode('png-bytes')], 'image.png', { type: 'image/png' });
    fireEvent.drop(textarea, { dataTransfer: { types: ['Files'], files: [file] } });

    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith(
        '',
        [expect.objectContaining({ name: 'image.png', mimeType: 'image/png' })],
        undefined,
      );
    });
  });

  it('ignores a dropped file while streaming', () => {
    render(<ChatInput isStreaming onStop={mockStopGeneration} />);

    const textarea = screen.getByPlaceholderText('Generating...');
    const file = new File([new TextEncoder().encode('png-bytes')], 'image.png', { type: 'image/png' });
    fireEvent.drop(textarea, { dataTransfer: { types: ['Files'], files: [file] } });

    expect(useChatStore.getState().pendingFiles).toHaveLength(0);
  });

  it('ignores a non-file drag (e.g. dragged text) and does not show the drop hint', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['text/plain'], files: [] } });

    expect(screen.queryByPlaceholderText('Drop to attach…')).not.toBeInTheDocument();

    fireEvent.drop(textarea, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(useChatStore.getState().pendingFiles).toHaveLength(0);
  });

  it('shows a drop hint on dragEnter and clears it on the matching dragLeave', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.getByPlaceholderText('Drop to attach…')).toBeInTheDocument();

    fireEvent.dragLeave(textarea);
    expect(screen.getByPlaceholderText('Type a message...')).toBeInTheDocument();
  });

  it('keeps the drop hint visible through a nested dragEnter/dragLeave pair', () => {
    render(<ChatInput />);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['Files'], files: [] } });
    fireEvent.dragEnter(textarea, { dataTransfer: { types: ['Files'], files: [] } });
    fireEvent.dragLeave(textarea);
    expect(screen.getByPlaceholderText('Drop to attach…')).toBeInTheDocument();

    fireEvent.dragLeave(textarea);
    expect(screen.getByPlaceholderText('Type a message...')).toBeInTheDocument();
  });

  it('clicking the reasoning toggle turns it off for the next send', async () => {
    useMockSettings.setState({ reasoningControlEnabled: true });
    const { container, rerender } = render(<ChatInput />);

    fireEvent.click(screen.getByLabelText('Reasoning on (click to turn off)'));
    rerender(<ChatInput />);
    expect(screen.getByLabelText('Reasoning off (click to turn on)')).toBeInTheDocument();
    expect(container.querySelector('[data-testid="LightbulbOutlinedIcon"]')).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    const sendButton = container.querySelector('[data-testid="SendIcon"]')?.closest('button');
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    fireEvent.click(sendButton!);

    await waitFor(() => {
      expect(mockSendMessage).toHaveBeenCalledWith('Hello', undefined, false);
    });
  });

  it('applies chatStore.composerDraft to the textarea and focuses it', () => {
    render(<ChatInput />);
    const textarea = screen.getByPlaceholderText('Type a message...');

    act(() => {
      useChatStore.setState({ composerDraft: { text: 'reverted text', id: 1 } });
    });

    expect((textarea as HTMLTextAreaElement).value).toBe('reverted text');
    expect(textarea).toHaveFocus();
  });

  it('re-applies a draft with the SAME text as long as its id is new (second revert of an unchanged message)', () => {
    render(<ChatInput />);
    const textarea = screen.getByPlaceholderText('Type a message...');

    act(() => {
      useChatStore.setState({ composerDraft: { text: 'repeat', id: 1 } });
    });
    expect((textarea as HTMLTextAreaElement).value).toBe('repeat');

    fireEvent.change(textarea, { target: { value: '' } });
    expect((textarea as HTMLTextAreaElement).value).toBe('');

    act(() => {
      useChatStore.setState({ composerDraft: { text: 'repeat', id: 2 } });
    });
    expect((textarea as HTMLTextAreaElement).value).toBe('repeat');
  });


  describe('Retry button', () => {
    const row = (id: string, role: Message['role'], content: string): Message =>
      ({ id, sessionId: 's', role, content }) as Message;

    it('is hidden on a normal finished turn', () => {
      mockMessages = [row('u', 'user', 'q'), row('a', 'assistant', 'answer')];
      render(<ChatInput />);
      expect(screen.queryByTestId('retry-generation')).not.toBeInTheDocument();
    });

    it('shows after a failed turn and retries without sending a message', () => {
      mockMessages = [row('u', 'user', 'q'), row('m', 'system', FAILED_MARKER)];
      const retryLastTurn = vi.fn();
      useChatStore.setState({ retryLastTurn });
      render(<ChatInput />);
      fireEvent.click(screen.getByTestId('retry-generation'));
      expect(retryLastTurn).toHaveBeenCalledTimes(1);
      expect(mockChat.sendMessage).not.toHaveBeenCalled();
    });

    it('is hidden while streaming', () => {
      mockMessages = [row('u', 'user', 'q'), row('m', 'system', FAILED_MARKER)];
      render(<ChatInput isStreaming />);
      expect(screen.queryByTestId('retry-generation')).not.toBeInTheDocument();
    });
  });
});

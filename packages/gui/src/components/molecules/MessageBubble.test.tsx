import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import MessageBubble from './MessageBubble';
import { useSettingsStore } from '../../stores/settingsStore';
import type { Message } from '../../types';

const createMessage = (overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  sessionId: 's1',
  role: 'user',
  content: 'Hello world',
  createdAt: 1700000000000,
  ...overrides,
});

describe('MessageBubble', () => {
  it('user messages have correct styling (blue background)', () => {
    const message = createMessage({ role: 'user', content: 'User message' });
    const { container } = render(<MessageBubble message={message} />);

    const paper = container.querySelector('.MuiPaper-root');
    expect(paper).toHaveStyle({ backgroundColor: 'primary.main' });
    expect(paper).toHaveStyle({ color: '#fff' });

    expect(screen.getByText('You')).toBeInTheDocument();
    expect(screen.getByText('User message')).toBeInTheDocument();
  });

  it('assistant messages use the active theme surface and text colors', () => {
    const message = createMessage({ role: 'assistant', content: 'Assistant reply' });
    const { container } = render(<MessageBubble message={message} />);

    const paper = container.querySelector('.MuiPaper-root');
    expect(paper).toHaveStyle({ backgroundColor: 'background.default' });
    expect(paper).toHaveStyle({ color: 'rgba(0, 0, 0, 0.87)' });

    expect(screen.getByText('Assistant')).toBeInTheDocument();
    expect(screen.getByText('Assistant reply')).toBeInTheDocument();
  });

  it('assistant messages fill the available width', () => {
    const message = createMessage({ role: 'assistant', content: 'Full width reply' });
    const { container } = render(<MessageBubble message={message} />);

    expect(container.querySelector('.MuiPaper-root')).toHaveStyle({
      display: 'block',
      width: '100%',
      maxWidth: '100%',
    });
  });

  it('content renders correctly', () => {
    const message = createMessage({ content: 'Some message content' });
    render(<MessageBubble message={message} />);

    expect(screen.getByText('Some message content')).toBeInTheDocument();
  });

  it('renders streaming cursor when isStreaming is true', () => {
    const message = createMessage({ role: 'assistant', content: 'Streaming' });
    const { container } = render(<MessageBubble message={message} isStreaming />);

    const textElement = container.querySelector('.MuiTypography-body1');
    expect(textElement).toHaveTextContent('Streaming');
  });

  it('handles null createdAt without showing Invalid Date', () => {
    const message = createMessage({ createdAt: undefined });
    render(<MessageBubble message={message} />);

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    // Should not contain "Invalid Date"
    expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  });

  it('handles 0 createdAt without showing Invalid Date', () => {
    const message = createMessage({ createdAt: 0 });
    render(<MessageBubble message={message} />);

    expect(screen.getByText('Hello world')).toBeInTheDocument();
    expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  });

  it('system messages render as a centered caption without a bubble or role chip', () => {
    const message = createMessage({ role: 'system', content: '⏹ Generation stopped' });
    const { container } = render(<MessageBubble message={message} />);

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

  it('assistant messages show the per-request model in the header', () => {
    const message = createMessage({ role: 'assistant', content: 'Reply', model: 'served-model' });
    render(<MessageBubble message={message} />);

    expect(screen.getByText('served-model')).toBeInTheDocument();
    expect(screen.queryByText('Assistant')).not.toBeInTheDocument();
  });

  it('assistant messages without a model fall back to the configured model', () => {
    useSettingsStore.setState({ selectedModel: 'configured-model' });
    try {
      const message = createMessage({ role: 'assistant', content: 'Reply' });
      render(<MessageBubble message={message} />);

      expect(screen.getByText('configured-model')).toBeInTheDocument();
      expect(screen.queryByText('Assistant')).not.toBeInTheDocument();
    } finally {
      useSettingsStore.setState({ selectedModel: '' });
    }
  });

  it('assistant messages without a model or configured model fall back to Assistant', () => {
    useSettingsStore.setState({ selectedModel: '' });
    try {
      const message = createMessage({ role: 'assistant', content: 'Reply' });
      render(<MessageBubble message={message} />);

      expect(screen.getByText('Assistant')).toBeInTheDocument();
    } finally {
      useSettingsStore.setState({ selectedModel: '' });
    }
  });
});

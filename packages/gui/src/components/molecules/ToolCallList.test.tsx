import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ToolCallList from './ToolCallList';
import { useChatStore } from '../../stores/chatStore';
import type { ToolCallState } from '../../types';

const setToolCalls = (toolCalls: ToolCallState[]) => {
  useChatStore.setState({ toolCalls });
};

describe('ToolCallList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setToolCalls([]);
  });

  it('renders nothing when there are no tool calls', () => {
    const { container } = render(<ToolCallList />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders one chip per tool call with server/tool label', () => {
    setToolCalls([
      { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'calling' },
      { callId: 'c2', toolName: 'srv__read', serverName: 'Echo', status: 'done', result: 'ok' },
    ]);
    render(<ToolCallList />);
    expect(screen.getByTestId('tool-call-c1')).toHaveTextContent('Echo/srv__echo');
    expect(screen.getByTestId('tool-call-c2')).toHaveTextContent('Echo/srv__read');
  });

  it('calling chip has primary color, done has success, error has error', () => {
    setToolCalls([
      { callId: 'c1', toolName: 't', serverName: 's', status: 'calling' },
      { callId: 'c2', toolName: 't', serverName: 's', status: 'done', result: 'x' },
      { callId: 'c3', toolName: 't', serverName: 's', status: 'error', error: 'boom' },
    ]);
    render(<ToolCallList />);
    expect(screen.getByTestId('tool-call-c1')).toHaveClass('MuiChip-colorPrimary');
    expect(screen.getByTestId('tool-call-c2')).toHaveClass('MuiChip-colorSuccess');
    expect(screen.getByTestId('tool-call-c3')).toHaveClass('MuiChip-colorError');
  });

  it('expanding a done chip reveals the result preview', () => {
    setToolCalls([{ callId: 'c1', toolName: 't', serverName: 's', status: 'done', result: 'the result' }]);
    render(<ToolCallList />);
    expect(screen.queryByText('the result')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.getByText('the result')).toBeInTheDocument();
  });

  it('expanding an error chip reveals the error message', () => {
    setToolCalls([{ callId: 'c1', toolName: 't', serverName: 's', status: 'error', error: 'boom' }]);
    render(<ToolCallList />);
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.getByText('boom')).toBeInTheDocument();
  });

  it('a calling chip without detail does not expand', () => {
    setToolCalls([{ callId: 'c1', toolName: 't', serverName: 's', status: 'calling' }]);
    render(<ToolCallList />);
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.queryByTestId('tool-call-more-c1')).not.toBeInTheDocument();
  });

  it('truncates previews over 500 chars and restores them via "show more"', () => {
    const longResult = 'x'.repeat(1200);
    setToolCalls([{ callId: 'c1', toolName: 't', serverName: 's', status: 'done', result: longResult }]);
    render(<ToolCallList />);
    fireEvent.click(screen.getByTestId('tool-call-c1'));

    const truncated = screen.getByText('x'.repeat(500));
    expect(truncated).toBeInTheDocument();
    expect(screen.queryByText(longResult)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tool-call-more-c1'));
    expect(screen.getByText(longResult)).toBeInTheDocument();
  });
});

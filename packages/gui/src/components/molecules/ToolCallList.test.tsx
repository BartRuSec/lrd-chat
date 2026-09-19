import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ToolCallList from './ToolCallList';
import type { ToolBlock } from '../../utils/turnReducer';

/** Fixtures are `TurnBlock`s now — the same records the reducer builds. */
const blocks = (list: Array<Omit<ToolBlock, 'kind' | 'round'>>): ToolBlock[] =>
  list.map((b) => ({ kind: 'tool', round: 0, ...b }));

describe('ToolCallList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when there are no tool calls', () => {
    const { container } = render(<ToolCallList toolCalls={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders one chip per tool call with server/tool label', () => {
    render(
      <ToolCallList
        toolCalls={blocks([
          { callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'calling' },
          { callId: 'c2', toolName: 'srv__read', serverName: 'Echo', status: 'done', result: 'ok' },
        ])}
      />,
    );
    expect(screen.getByTestId('tool-call-c1')).toHaveTextContent('Echo/srv__echo');
    expect(screen.getByTestId('tool-call-c2')).toHaveTextContent('Echo/srv__read');
  });

  it('calling chip has primary color, done has success, error has error', () => {
    render(
      <ToolCallList
        toolCalls={blocks([
          { callId: 'c1', toolName: 't', serverName: 's', status: 'calling' },
          { callId: 'c2', toolName: 't', serverName: 's', status: 'done', result: 'x' },
          { callId: 'c3', toolName: 't', serverName: 's', status: 'error', error: 'boom' },
        ])}
      />,
    );
    expect(screen.getByTestId('tool-call-c1')).toHaveClass('MuiChip-colorPrimary');
    expect(screen.getByTestId('tool-call-c2')).toHaveClass('MuiChip-colorSuccess');
    expect(screen.getByTestId('tool-call-c3')).toHaveClass('MuiChip-colorError');
  });

  it('expanding a done chip reveals the result preview', () => {
    render(
      <ToolCallList toolCalls={blocks([{ callId: 'c1', toolName: 't', serverName: 's', status: 'done', result: 'the result' }])} />,
    );
    expect(screen.queryByText('the result')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.getByText('the result')).toBeInTheDocument();
  });

  it('expanding an error chip reveals the error message', () => {
    render(
      <ToolCallList toolCalls={blocks([{ callId: 'c1', toolName: 't', serverName: 's', status: 'error', error: 'boom' }])} />,
    );
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.getByText('boom')).toBeInTheDocument();
  });

  it('a calling chip without detail does not expand', () => {
    render(<ToolCallList toolCalls={blocks([{ callId: 'c1', toolName: 't', serverName: 's', status: 'calling' }])} />);
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.queryByTestId('tool-call-more-c1')).not.toBeInTheDocument();
  });

  it('truncates previews over 500 chars and restores them via "show more"', () => {
    const longResult = 'x'.repeat(1200);
    render(
      <ToolCallList toolCalls={blocks([{ callId: 'c1', toolName: 't', serverName: 's', status: 'done', result: longResult }])} />,
    );
    fireEvent.click(screen.getByTestId('tool-call-c1'));

    const truncated = screen.getByText('x'.repeat(500));
    expect(truncated).toBeInTheDocument();
    expect(screen.queryByText(longResult)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tool-call-more-c1'));
    expect(screen.getByText(longResult)).toBeInTheDocument();
  });
});

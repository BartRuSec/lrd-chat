import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ToolCallList from './ToolCallList';
import type { ToolCallDisplay } from '../../utils/turnReducer';

const calls = (list: Array<Omit<ToolCallDisplay, 'kind' | 'round'>>): ToolCallDisplay[] => list;

describe('ToolCallList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when there are no tool calls', () => {
    const { container } = render(<ToolCallList toolCalls={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  // ── Always a server chip first, even for a single call ────────────────────

  it('a server chip is shown even for a single call — no direct collapse to the call chip', () => {
    render(
      <ToolCallList
        toolCalls={calls([{ callId: 'c1', toolName: 'srv__echo', serverName: 'Echo', status: 'done', result: 'ok' }])}
      />,
    );
    const serverChip = screen.getByTestId('server-tool-chip-Echo');
    expect(serverChip).toHaveTextContent('Echo · 1');
    expect(screen.queryByTestId('tool-call-c1')).not.toBeInTheDocument();

    fireEvent.click(serverChip);
    const callChip = screen.getByTestId('tool-call-c1');
    expect(callChip).toHaveTextContent('srv__echo');

    expect(screen.queryByText('ok')).not.toBeInTheDocument();
    fireEvent.click(callChip);
    expect(screen.getByText('ok')).toBeInTheDocument();
  });

  // ── Different servers side by side ────────────────────────────────────────

  it('different servers each get their own chip, in the same row, independent of each other', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'echo', serverName: 'Alpha', status: 'done', result: 'a' },
          { callId: 'c2', toolName: 'search', serverName: 'Beta', status: 'done', result: 'b' },
        ])}
      />,
    );
    expect(screen.getByTestId('server-tool-chip-Alpha')).toHaveTextContent('Alpha · 1');
    expect(screen.getByTestId('server-tool-chip-Beta')).toHaveTextContent('Beta · 1');

    fireEvent.click(screen.getByTestId('server-tool-chip-Alpha'));
    expect(screen.getByTestId('tool-call-c1')).toBeInTheDocument();
    // Beta stays collapsed — expanding Alpha doesn't touch it.
    expect(screen.queryByTestId('tool-call-c2')).not.toBeInTheDocument();
  });

  // ── Expanding a server reveals a flat, chronological call list ───────────

  it('expanding a server reveals its calls as a flat list, in call order — NOT grouped/reordered by tool name', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'search', serverName: 'Echo', status: 'done', result: 'a' },
          { callId: 'c2', toolName: 'fetch', serverName: 'Echo', status: 'done', result: 'b' },
          { callId: 'c3', toolName: 'search', serverName: 'Echo', status: 'done', result: 'c' },
        ])}
      />,
    );
    fireEvent.click(screen.getByTestId('server-tool-chip-Echo'));

    // No intermediate "tool name" aggregate chips at all.
    expect(screen.queryByTestId(/tool-name-chip-/)).not.toBeInTheDocument();

    const chips = screen.getAllByTestId(/^tool-call-c\d$/);
    expect(chips.map((c) => c.getAttribute('data-testid'))).toEqual(['tool-call-c1', 'tool-call-c2', 'tool-call-c3']);
    expect(chips[0]).toHaveTextContent('search');
    expect(chips[1]).toHaveTextContent('fetch');
    expect(chips[2]).toHaveTextContent('search');
  });

  it('an in-flight call in the group makes the server chip primary-colored, even if another call in it already errored', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'echo', serverName: 'Echo', status: 'error', error: 'boom' },
          { callId: 'c2', toolName: 'greet', serverName: 'Echo', status: 'calling' },
        ])}
      />,
    );
    expect(screen.getByTestId('server-tool-chip-Echo')).toHaveClass('MuiChip-colorPrimary');
  });

  it('with nothing in flight, the server chip is green as long as at least one call succeeded, with the failure count called out', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'echo', serverName: 'Echo', status: 'done', result: 'a' },
          { callId: 'c2', toolName: 'greet', serverName: 'Echo', status: 'error', error: 'boom' },
        ])}
      />,
    );
    const chip = screen.getByTestId('server-tool-chip-Echo');
    expect(chip).toHaveClass('MuiChip-colorSuccess');
    expect(chip).toHaveTextContent('(1 failed)');
  });

  it('is red only when every call to that server failed', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'echo', serverName: 'Echo', status: 'error', error: 'boom' },
          { callId: 'c2', toolName: 'greet', serverName: 'Echo', status: 'error', error: 'bang' },
        ])}
      />,
    );
    expect(screen.getByTestId('server-tool-chip-Echo')).toHaveClass('MuiChip-colorError');
  });

  it('shows a server-name header only when more than one server is expanded at once', () => {
    render(
      <ToolCallList
        toolCalls={calls([
          { callId: 'c1', toolName: 'echo', serverName: 'Alpha', status: 'done', result: 'a' },
          { callId: 'c2', toolName: 'search', serverName: 'Beta', status: 'done', result: 'b' },
        ])}
      />,
    );

    fireEvent.click(screen.getByTestId('server-tool-chip-Alpha'));
    expect(screen.queryByTestId('server-group-header-Alpha')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('server-tool-chip-Beta'));
    expect(screen.getByTestId('server-group-header-Alpha')).toHaveTextContent('Alpha');
    expect(screen.getByTestId('server-group-header-Beta')).toHaveTextContent('Beta');
  });

  it('truncates long previews with "show more", same as before', () => {
    const longResult = 'x'.repeat(1200);
    render(
      <ToolCallList
        toolCalls={calls([{ callId: 'c1', toolName: 't', serverName: 's', status: 'done', result: longResult }])}
      />,
    );
    fireEvent.click(screen.getByTestId('server-tool-chip-s'));
    fireEvent.click(screen.getByTestId('tool-call-c1'));
    expect(screen.getByText('x'.repeat(500))).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('tool-call-more-c1'));
    expect(screen.getByText(longResult)).toBeInTheDocument();
  });
});

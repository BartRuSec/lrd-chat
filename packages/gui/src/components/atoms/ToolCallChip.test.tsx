import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ToolCallChip from './ToolCallChip';
import type { ToolBlock } from '../../utils/turnReducer';

const ERROR_ICON_PATH = 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2m1 15h-2v-2h2zm0-4h-2V7h2z';

const base: ToolBlock = {
  kind: 'tool',
  round: 0,
  callId: 'call-1',
  toolName: 'read_file',
  serverName: 'fs',
  status: 'done',
  result: 'result text',
};

describe('ToolCallChip', () => {
  it('renders the server/tool label with a status icon', () => {
    render(
      <ToolCallChip toolCall={base} isExpanded={false} isFullyShown={false} onToggle={vi.fn()} onShowFull={vi.fn()} />,
    );
    const chip = screen.getByTestId('tool-call-call-1');
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent('read_file');
    expect(chip.querySelector('svg')).not.toBeNull();
  });

  it('renders the error icon for status=error', () => {
    render(
      <ToolCallChip
        toolCall={{ ...base, status: 'error', result: undefined, error: 'boom' }}
        isExpanded={false}
        isFullyShown={false}
        onToggle={vi.fn()}
        onShowFull={vi.fn()}
      />,
    );
    const chip = screen.getByTestId('tool-call-call-1');
    expect(chip.querySelector('svg path')?.getAttribute('d')).toBe(ERROR_ICON_PATH);
    expect(chip).toHaveClass('MuiChip-colorError');
  });

  it('renders an amber "blocked", not a red "error", chip for status=limited', () => {
    render(
      <ToolCallChip
        toolCall={{ ...base, status: 'limited', result: undefined, error: 'MCP tool-call limit for server "s" reached (2 per turn)' }}
        isExpanded={false}
        isFullyShown={false}
        onToggle={vi.fn()}
        onShowFull={vi.fn()}
      />,
    );
    const chip = screen.getByTestId('tool-call-call-1');
    expect(chip).toHaveClass('MuiChip-colorWarning');
    expect(chip).not.toHaveClass('MuiChip-colorError');
    // Detail preview reads the limit message, same field the error path uses.
    expect(chip.querySelector('svg path')?.getAttribute('d')).not.toBe(ERROR_ICON_PATH);
  });

  it('expands to show the limit message for status=limited, same as an error would', () => {
    render(
      <ToolCallChip
        toolCall={{ ...base, status: 'limited', result: undefined, error: 'MCP tool-call limit for server "s" reached (2 per turn)' }}
        isExpanded
        isFullyShown={false}
        onToggle={vi.fn()}
        onShowFull={vi.fn()}
      />,
    );
    expect(screen.getByText('MCP tool-call limit for server "s" reached (2 per turn)')).toBeInTheDocument();
  });

  it('expands the preview on click when detail is present', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(<ToolCallChip toolCall={base} isExpanded isFullyShown={false} onToggle={onToggle} onShowFull={vi.fn()} />);
    expect(screen.getByText('result text')).toBeInTheDocument();
    await user.click(screen.getByTestId('tool-call-call-1'));
    expect(onToggle).toHaveBeenCalledWith('call-1');
  });

  it('truncates previews over 500 chars and shows "show more"', () => {
    const long = 'x'.repeat(600);
    render(
      <ToolCallChip toolCall={{ ...base, result: long }} isExpanded isFullyShown={false} onToggle={vi.fn()} onShowFull={vi.fn()} />,
    );
    expect(screen.getByText('x'.repeat(500))).toBeInTheDocument();
    expect(screen.getByTestId('tool-call-more-call-1')).toHaveTextContent('show more');
  });

  it('shows the full preview after "show more" (isFullyShown)', () => {
    const long = 'x'.repeat(600);
    render(
      <ToolCallChip toolCall={{ ...base, result: long }} isExpanded isFullyShown onToggle={vi.fn()} onShowFull={vi.fn()} />,
    );
    expect(screen.getByText(long)).toBeInTheDocument();
    expect(screen.queryByTestId('tool-call-more-call-1')).toBeNull();
  });

  it('does not expand when there is no detail', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ToolCallChip toolCall={{ ...base, result: undefined }} isExpanded={false} isFullyShown={false} onToggle={onToggle} onShowFull={vi.fn()} />,
    );
    await user.click(screen.getByTestId('tool-call-call-1'));
    expect(onToggle).not.toHaveBeenCalled();
  });
});

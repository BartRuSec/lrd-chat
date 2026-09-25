import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ToolGroupChip from './ToolGroupChip';
import type { StatusCounts } from '../../utils/groupToolCalls';

const counts = (over: Partial<StatusCounts>): StatusCounts => ({
  status: 'done',
  successCount: 0,
  errorCount: 0,
  limitedCount: 0,
  callingCount: 0,
  total: 0,
  ...over,
});

describe('ToolGroupChip', () => {
  it('renders the label and total count, and calls onToggle on click', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ToolGroupChip
        label="Echo Server"
        counts={counts({ status: 'done', successCount: 3, total: 3 })}
        expanded={false}
        onToggle={onToggle}
        testId="g1"
      />,
    );
    const chip = screen.getByTestId('g1');
    expect(chip).toHaveTextContent('Echo Server · 3');
    await user.click(chip);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('status drives color: calling=primary, done=success, error=error', () => {
    const { rerender } = render(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'calling', callingCount: 1, total: 2 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    expect(screen.getByTestId('g')).toHaveClass('MuiChip-colorPrimary');

    rerender(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'done', successCount: 2, total: 2 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    expect(screen.getByTestId('g')).toHaveClass('MuiChip-colorSuccess');

    rerender(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'error', errorCount: 2, total: 2 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    expect(screen.getByTestId('g')).toHaveClass('MuiChip-colorError');
  });

  it('renders amber (not red) for status=limited, with no icon overlap with error', () => {
    render(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'limited', limitedCount: 2, total: 2 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    const chip = screen.getByTestId('g');
    expect(chip).toHaveClass('MuiChip-colorWarning');
    expect(chip).not.toHaveClass('MuiChip-colorError');
  });

  it('is green (not red or amber) when some calls succeeded even though others were blocked by the turn budget', () => {
    render(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'done', successCount: 2, limitedCount: 4, total: 6 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    const chip = screen.getByTestId('g');
    expect(chip).toHaveClass('MuiChip-colorSuccess');
    expect(chip).toHaveTextContent('s · 6');
    expect(chip).toHaveTextContent('(4 skipped)');
    expect(chip).not.toHaveTextContent('failed');
  });

  it('is green (not red) when some calls succeeded even though others in the group failed', () => {
    render(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'done', successCount: 15, errorCount: 2, total: 17 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    const chip = screen.getByTestId('g');
    expect(chip).toHaveClass('MuiChip-colorSuccess');
    expect(chip).toHaveTextContent('s · 17');
    expect(chip).toHaveTextContent('(2 failed)');
  });

  it('does not call out a failure count when there are no failures, or when everything failed', () => {
    const { rerender } = render(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'done', successCount: 3, total: 3 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    expect(screen.getByTestId('g')).not.toHaveTextContent('failed');

    rerender(
      <ToolGroupChip
        label="s"
        counts={counts({ status: 'error', errorCount: 3, total: 3 })}
        expanded={false}
        onToggle={vi.fn()}
        testId="g"
      />,
    );
    // Everything failed — the color already says so; no redundant "(3 failed)".
    expect(screen.getByTestId('g')).not.toHaveTextContent('failed');
  });

  it('shows a trailing arrow that flips with expand state — always outlined (filled reads too close to the bubble background in dark mode)', () => {
    const { rerender } = render(
      <ToolGroupChip label="s" counts={counts({ successCount: 2, total: 2 })} expanded={false} onToggle={vi.fn()} testId="g" />,
    );
    expect(screen.getByTestId('g')).toHaveClass('MuiChip-outlined');
    expect(screen.getByTestId('g')).toHaveTextContent('▸');

    rerender(
      <ToolGroupChip label="s" counts={counts({ successCount: 2, total: 2 })} expanded onToggle={vi.fn()} testId="g" />,
    );
    expect(screen.getByTestId('g')).toHaveClass('MuiChip-outlined');
    expect(screen.getByTestId('g')).toHaveTextContent('▾');
  });
});

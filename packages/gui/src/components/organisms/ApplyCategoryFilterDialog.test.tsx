import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ApplyCategoryFilterDialog from './ApplyCategoryFilterDialog';
import type { Category } from '../../types';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  collapsed: false,
  filter: { phrases: ['react'], matchMode: 'any', active: true },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const renderDialog = (props: Record<string, unknown> = {}) => {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  const utils = render(
    <ApplyCategoryFilterDialog
      open
      onClose={onClose}
      category={makeCategory()}
      unassignedCount={10}
      progress={null}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { utils, onClose, onConfirm };
};

describe('ApplyCategoryFilterDialog', () => {
  it('does not render when category is null', () => {
    render(
      <ApplyCategoryFilterDialog open onClose={vi.fn()} category={null} unassignedCount={0} progress={null} onConfirm={vi.fn()} />,
    );
    expect(screen.queryByText('Execute Filter')).not.toBeInTheDocument();
  });

  it('shows the unassigned count and the category name in the warning', () => {
    renderDialog({ unassignedCount: 42 });
    expect(screen.getByText(/Check 42 unassigned chats/)).toBeInTheDocument();
    expect(screen.getByText(/"Work"/)).toBeInTheDocument();
  });

  it('Confirm fires onConfirm', () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByTestId('apply-filter-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('confirm is disabled when there are zero unassigned sessions', () => {
    renderDialog({ unassignedCount: 0 });
    expect(screen.getByTestId('apply-filter-dialog-confirm')).toBeDisabled();
  });

  it('Cancel closes without confirming', () => {
    const { onClose, onConfirm } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('shows a determinate progress bar and hides Cancel/Confirm while a batch run is in flight', () => {
    renderDialog({ progress: { processed: 10, total: 40 } });
    expect(screen.getByText(/10 of 40/)).toBeInTheDocument();
    const bar = screen.getByTestId('apply-filter-dialog-progress');
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-filter-dialog-confirm')).not.toBeInTheDocument();
  });

  it('Escape closes the dialog when idle, but not while a batch run is in flight', () => {
    const idle = renderDialog();
    fireEvent.keyDown(idle.utils.getByRole('dialog'), { key: 'Escape' });
    expect(idle.onClose).toHaveBeenCalledTimes(1);

    const running = renderDialog({ progress: { processed: 5, total: 20 } });
    fireEvent.keyDown(running.utils.getByRole('dialog'), { key: 'Escape' });
    expect(running.onClose).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ApplyCategoryFilterDialog from './ApplyCategoryFilterDialog';

const renderDialog = (props: Record<string, unknown> = {}) => {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  const utils = render(
    <ApplyCategoryFilterDialog
      open
      onClose={onClose}
      unassignedCount={10}
      progress={null}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { utils, onClose, onConfirm };
};

describe('ApplyCategoryFilterDialog', () => {
  it('shows the unassigned count in the confirmation text', () => {
    renderDialog({ unassignedCount: 42 });
    expect(screen.getByText(/Check 42 unassigned chats/)).toBeInTheDocument();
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

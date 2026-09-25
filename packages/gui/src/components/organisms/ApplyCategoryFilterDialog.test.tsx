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
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { utils, onClose, onConfirm };
};

describe('ApplyCategoryFilterDialog', () => {
  it('does not render when category is null', () => {
    render(
      <ApplyCategoryFilterDialog open onClose={vi.fn()} category={null} unassignedCount={0} onConfirm={vi.fn()} />,
    );
    expect(screen.queryByText('Apply Filter to Existing Sessions')).not.toBeInTheDocument();
  });

  it('shows the unassigned count and the category name', () => {
    renderDialog({ unassignedCount: 42 });
    expect(screen.getByText(/All unassigned — 42/)).toBeInTheDocument();
    expect(screen.getByText(/"Work"/)).toBeInTheDocument();
  });

  it('defaults to "all" scope — confirm calls onConfirm({})', () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByTestId('apply-filter-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({});
  });

  it('selecting "limit" reveals a number field; confirm is disabled until a valid positive integer is entered', () => {
    const { onConfirm } = renderDialog();
    fireEvent.click(screen.getByTestId('apply-filter-dialog-limit'));
    expect(screen.getByTestId('apply-filter-dialog-confirm')).toBeDisabled();

    fireEvent.change(screen.getByTestId('apply-filter-dialog-limit-input'), { target: { value: '0' } });
    expect(screen.getByTestId('apply-filter-dialog-confirm')).toBeDisabled();

    fireEvent.change(screen.getByTestId('apply-filter-dialog-limit-input'), { target: { value: '5' } });
    expect(screen.getByTestId('apply-filter-dialog-confirm')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('apply-filter-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({ limit: 5 });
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
});

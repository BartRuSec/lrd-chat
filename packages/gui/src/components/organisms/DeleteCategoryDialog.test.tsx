import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import DeleteCategoryDialog from './DeleteCategoryDialog';
import type { Category } from '../../types';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  collapsed: false,
  filter: { phrases: [], matchMode: 'any', active: false },
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const renderDialog = (sessionCount: number, props: Record<string, unknown> = {}) => {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  const utils = render(
    <DeleteCategoryDialog
      open
      onClose={onClose}
      category={makeCategory()}
      sessionCount={sessionCount}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { utils, onClose, onConfirm };
};

describe('DeleteCategoryDialog', () => {
  it('sessionCount = 0: confirm text names the category; single Delete → onConfirm("only")', () => {
    const { onConfirm } = renderDialog(0, { category: makeCategory({ name: 'Work' }) });
    expect(screen.getByText('Are you sure you want to delete category "Work"?')).toBeInTheDocument();
    expect(screen.queryByTestId('delete-category-only')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delete-category-with-sessions')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('delete-category-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('only');
  });

  it('sessionCount = 1: names the category and uses the singular "chat"', () => {
    renderDialog(1);
    expect(screen.getByText('Category "Work" has 1 chat.')).toBeInTheDocument();
  });

  it('sessionCount > 1: uses the plural "chats" and shows all three buttons', () => {
    const { onClose, onConfirm } = renderDialog(3);
    expect(screen.getByText('Category "Work" has 3 chats.')).toBeInTheDocument();
    // exact labels
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete category only' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete category and chats' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Delete category only' }));
    expect(onConfirm).toHaveBeenCalledWith('only');
    fireEvent.click(screen.getByRole('button', { name: 'Delete category and chats' }));
    expect(onConfirm).toHaveBeenCalledWith('with-sessions');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not render when category is null', () => {
    render(
      <DeleteCategoryDialog
        open
        onClose={vi.fn()}
        category={null}
        sessionCount={0}
        onConfirm={vi.fn()}
      />,
    );
    expect(screen.queryByText('Delete Category')).not.toBeInTheDocument();
  });
});

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CategoryDialog from './CategoryDialog';
import type { Category } from '../../types';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  collapsed: false,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const renderDialog = (props: Record<string, unknown> = {}) => {
  const onClose = vi.fn();
  const onSubmit = vi.fn();
  const utils = render(
    <CategoryDialog open onClose={onClose} category={null} onSubmit={onSubmit} {...props} />,
  );
  return { utils, onClose, onSubmit };
};

describe('CategoryDialog', () => {
  it('create mode: title "New Category", empty field, Save disabled until non-empty', () => {
    renderDialog();
    expect(screen.getByText('New Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('');
    expect(screen.getByTestId('category-dialog-save')).toBeDisabled();

    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '   ' } });
    expect(screen.getByTestId('category-dialog-save')).toBeDisabled();

    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    expect(screen.getByTestId('category-dialog-save')).not.toBeDisabled();
  });

  it('Save submits the trimmed name', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '  Work  ' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work');
  });

  it('edit mode: title "Edit Category", field prefilled with the category name', () => {
    renderDialog({ category: makeCategory({ name: 'Home' }) });
    expect(screen.getByText('Edit Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('Home');
  });

  it('Cancel closes without submitting', () => {
    const { onClose, onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter in the field submits the trimmed name', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.keyDown(screen.getByTestId('category-dialog-name'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('Work');
  });

  it('does not render when closed', () => {
    render(<CategoryDialog open={false} onClose={vi.fn()} category={null} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });
});

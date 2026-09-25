import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CategoryDialog from './CategoryDialog';
import type { Category } from '../../types';
import { useCategoryStore } from '../../stores/categoryStore';
import { MAX_ACTIVE_CATEGORY_FILTERS } from '@lrdchat/constants';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  collapsed: false,
  filter: { phrases: [], matchMode: 'any', active: false },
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

  it('Save submits the trimmed name with the default filter (any mode, inactive, no phrases)', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '  Work  ' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { phrases: [], matchMode: 'any', active: false });
  });

  it('parses the comma-separated phrases field, trimming and dropping empties', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.change(screen.getByTestId('category-dialog-phrases'), {
      target: { value: ' React,  React Native ,,JSX ' },
    });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', {
      phrases: ['React', 'React Native', 'JSX'],
      matchMode: 'any',
      active: false,
    });
  });

  it('match-mode toggle switches between any and all', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByTestId('category-dialog-match-mode-all'));
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { phrases: [], matchMode: 'all', active: false });
  });

  it('active switch toggles on', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByLabelText('Active'));
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { phrases: [], matchMode: 'any', active: true });
  });

  it('edit mode: title "Edit Category", fields prefilled from the category', () => {
    renderDialog({
      category: makeCategory({ name: 'Home', filter: { phrases: ['a', 'b'], matchMode: 'all', active: true } }),
    });
    expect(screen.getByText('Edit Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('Home');
    expect(screen.getByTestId('category-dialog-phrases')).toHaveValue('a, b');
    expect(screen.getByTestId('category-dialog-match-mode-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Active')).toBeChecked();
  });

  it('Cancel closes without submitting', () => {
    const { onClose, onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter in the name field submits', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.keyDown(screen.getByTestId('category-dialog-name'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('Work', { phrases: [], matchMode: 'any', active: false });
  });

  it('does not render when closed', () => {
    render(<CategoryDialog open={false} onClose={vi.fn()} category={null} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });

  describe('active-filter cap', () => {
    afterEach(() => {
      useCategoryStore.setState({ categories: [] });
    });

    it('disables turning Active on once MAX_ACTIVE_CATEGORY_FILTERS other categories are already active', () => {
      const active = Array.from({ length: MAX_ACTIVE_CATEGORY_FILTERS }, (_, i) =>
        makeCategory({ id: `c${i}`, filter: { phrases: ['x'], matchMode: 'any', active: true } }),
      );
      useCategoryStore.setState({ categories: active });

      renderDialog(); // new category — not itself in the active list
      expect(screen.getByLabelText('Active')).toBeDisabled();
    });

    it('does not disable the switch for a category that is already active itself (its own slot does not count against it)', () => {
      const active = Array.from({ length: MAX_ACTIVE_CATEGORY_FILTERS - 1 }, (_, i) =>
        makeCategory({ id: `c${i}`, filter: { phrases: ['x'], matchMode: 'any', active: true } }),
      );
      const self = makeCategory({ id: 'self', filter: { phrases: ['x'], matchMode: 'any', active: true } });
      useCategoryStore.setState({ categories: [...active, self] });

      renderDialog({ category: self });
      expect(screen.getByLabelText('Active')).not.toBeDisabled();
    });
  });
});

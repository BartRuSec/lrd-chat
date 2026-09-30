import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CategoryDialog from './CategoryDialog';
import type { Category } from '../../types';
import { useCategoryStore } from '../../stores/categoryStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrdchat/constants';

const makeCategory = (over: Partial<Category> = {}): Category => ({
  id: 'c1',
  name: 'Work',
  description: '',
  collapsed: false,
  autoClassifyActive: false,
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
  beforeEach(() => {
    // Most tests here exercise the dialog's OTHER fields and only
    // incidentally touch the Auto-classify switch — default to a "ready"
    // embeddings baseline (Local mode, model downloaded) so the switch is
    // visible; the hide-when-not-ready behavior gets its own describe block.
    useSettingsStore.setState({ apiType: 'openai', embeddingsProvider: 'local', localEmbeddingsModelReady: true, autoClassifyEnabled: true });
  });
  afterEach(() => {
    useSettingsStore.setState({ apiType: 'openai', embeddingsProvider: 'local', localEmbeddingsModelReady: true, autoClassifyEnabled: true });
  });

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

  it('Save submits the trimmed name with an empty description, auto-classify ON by default (embeddings ready)', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '  Work  ' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: true });
  });

  it('trims the description field', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.change(screen.getByTestId('category-dialog-description'), {
      target: { value: '  client emails, inbox triage  ' },
    });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', {
      name: 'Work',
      description: 'client emails, inbox triage',
      active: true,
    });
  });

  it('auto-classify switch toggles off', () => {
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByLabelText('Auto-classify'));
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('does not default a NEW category to Auto-classify ON when embeddings are not ready', () => {
    useSettingsStore.setState({ embeddingsProvider: 'local', localEmbeddingsModelReady: false });
    const { onSubmit } = renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('an EXISTING category keeps its saved auto-classify value, ignoring the new-category default', () => {
    const { onSubmit } = renderDialog({ category: makeCategory({ autoClassifyActive: false }) });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('edit mode: title "Edit Category", fields prefilled from the category', () => {
    renderDialog({
      category: makeCategory({ name: 'Home', description: 'client emails', autoClassifyActive: true }),
    });
    expect(screen.getByText('Edit Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('Home');
    expect(screen.getByTestId('category-dialog-description')).toHaveValue('client emails');
    expect(screen.getByLabelText('Auto-classify')).toBeChecked();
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
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: true });
  });

  it('does not render when closed', () => {
    render(<CategoryDialog open={false} onClose={vi.fn()} category={null} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });

  describe('active-classify cap', () => {
    afterEach(() => {
      useCategoryStore.setState({ categories: [] });
    });

    it('disables turning Auto-classify on once MAX_ACTIVE_CLASSIFY_CATEGORIES other categories are already active', () => {
      const active = Array.from({ length: MAX_ACTIVE_CLASSIFY_CATEGORIES }, (_, i) =>
        makeCategory({ id: `c${i}`, autoClassifyActive: true }),
      );
      useCategoryStore.setState({ categories: active });

      renderDialog(); // new category — not itself in the active list
      expect(screen.getByLabelText('Auto-classify')).toBeDisabled();
    });

    it('does not disable the switch for a category that is already active itself (its own slot does not count against it)', () => {
      const active = Array.from({ length: MAX_ACTIVE_CLASSIFY_CATEGORIES - 1 }, (_, i) =>
        makeCategory({ id: `c${i}`, autoClassifyActive: true }),
      );
      const self = makeCategory({ id: 'self', autoClassifyActive: true });
      useCategoryStore.setState({ categories: [...active, self] });

      renderDialog({ category: self });
      expect(screen.getByLabelText('Auto-classify')).not.toBeDisabled();
    });
  });

  describe('no embeddings backend usable — hidden, not disabled', () => {
    it('hides the Auto-classify switch (Local mode, no model downloaded) and shows a hint instead', () => {
      useSettingsStore.setState({ embeddingsProvider: 'local', localEmbeddingsModelReady: false });
      renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
      expect(screen.getByTestId('category-dialog-no-embeddings-hint')).toBeInTheDocument();
    });

    it('hides the Auto-classify switch (API mode, Anthropic connection)', () => {
      useSettingsStore.setState({ embeddingsProvider: 'api', apiType: 'anthropic', embeddingsModel: 'text-embedding-3-small' });
      renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
    });

    it('hides the Auto-classify switch (API mode, no model typed)', () => {
      useSettingsStore.setState({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: '' });
      renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
    });

    it('shows the switch again once a local model is ready', () => {
      useSettingsStore.setState({ embeddingsProvider: 'local', localEmbeddingsModelReady: false });
      const { utils } = renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();

      useSettingsStore.setState({ localEmbeddingsModelReady: true });
      utils.rerender(<CategoryDialog open onClose={vi.fn()} category={null} onSubmit={vi.fn()} />);
      expect(screen.getByLabelText('Auto-classify')).toBeInTheDocument();
    });
  });

  describe('global auto-classify switch (Settings → Advanced) off', () => {
    it('hides the per-category switch and shows a distinct hint, even though embeddings are ready', () => {
      useSettingsStore.setState({ embeddingsProvider: 'local', localEmbeddingsModelReady: true, autoClassifyEnabled: false });
      renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
      expect(screen.getByText('Auto-classify is turned off in Settings.')).toBeInTheDocument();
    });
  });
});

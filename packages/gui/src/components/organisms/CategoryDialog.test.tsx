import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import CategoryDialog from './CategoryDialog';
import type { Category, SettingsSnapshot } from '../../types';
import { setEventsChannel, emitDataChanged } from '../../test/eventsChannel';
import { settingsSnapshot as buildSnapshot } from '../../test/settingsSnapshot';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrd-chat/shared/constants';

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

// This dialog's defaults: local provider, model on disk, auto-classify on — so by default
// embeddings are ready and the switch shows (derived fields come from the shared builder).
const settingsSnapshot = (over: Partial<SettingsSnapshot> = {}) =>
  buildSnapshot({
    apiEndpoint: '',
    temperature: 0,
    maxTokens: 0,
    embeddingsProvider: 'local',
    localEmbeddingsModelId: '',
    embeddingsModel: '',
    localEmbeddingsModelReady: true,
    autoClassifyEnabled: true,
    ...over,
  });

// The dialog's mount-time reads: `settings:get` (embeddings readiness, global
// auto-classify switch) and `categories:get` (the active-classify cap). Tests
// re-point the settings mock before rendering; the category list is mutated in
// place and re-read on each fetch.
const getSettings = vi.fn();
const categoryList: Category[] = [];

describe('CategoryDialog', () => {
  const renderDialog = async (props: Record<string, unknown> = {}) => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    const utils = render(
      <CategoryDialog open onClose={onClose} category={null} onSubmit={onSubmit} {...props} />,
    );
    // Settle the mount fetches (settings + categories) so the Auto-classify
    // switch renders from real settings, not the unloaded placeholder.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return { utils, onClose, onSubmit };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    categoryList.length = 0;
    // Most tests here exercise the dialog's OTHER fields and only
    // incidentally touch the Auto-classify switch — default to a "ready"
    // embeddings baseline (Local mode, model downloaded, global switch on) so
    // the switch is visible; the hide-when-not-ready behavior gets its own
    // describe block.
    getSettings.mockResolvedValue(settingsSnapshot());
    setEventsChannel({
      getSettings,
      getCategories: async () => [...categoryList],
    });
  });

  it('create mode: title "New Category", empty field, Save disabled until non-empty', async () => {
    await renderDialog();
    expect(screen.getByText('New Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('');
    expect(screen.getByTestId('category-dialog-save')).toBeDisabled();

    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '   ' } });
    expect(screen.getByTestId('category-dialog-save')).toBeDisabled();

    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    expect(screen.getByTestId('category-dialog-save')).not.toBeDisabled();
  });

  it('Save submits the trimmed name with an empty description, auto-classify ON by default (embeddings ready)', async () => {
    const { onSubmit } = await renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: '  Work  ' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: true });
  });

  it('trims the description field', async () => {
    const { onSubmit } = await renderDialog();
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

  it('auto-classify switch toggles off', async () => {
    const { onSubmit } = await renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByLabelText('Auto-classify'));
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('does not default a NEW category to Auto-classify ON when embeddings are not ready', async () => {
    getSettings.mockResolvedValue(settingsSnapshot({ localEmbeddingsModelReady: false }));
    const { onSubmit } = await renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('an EXISTING category keeps its saved auto-classify value, ignoring the new-category default', async () => {
    const { onSubmit } = await renderDialog({ category: makeCategory({ autoClassifyActive: false }) });
    fireEvent.click(screen.getByTestId('category-dialog-save'));
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: false });
  });

  it('edit mode: title "Edit Category", fields prefilled from the category', async () => {
    await renderDialog({
      category: makeCategory({ name: 'Home', description: 'client emails', autoClassifyActive: true }),
    });
    expect(screen.getByText('Edit Category')).toBeInTheDocument();
    expect(screen.getByTestId('category-dialog-name')).toHaveValue('Home');
    expect(screen.getByTestId('category-dialog-description')).toHaveValue('client emails');
    expect(screen.getByLabelText('Auto-classify')).toBeChecked();
  });

  it('Cancel closes without submitting', async () => {
    const { onClose, onSubmit } = await renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter in the name field submits', async () => {
    const { onSubmit } = await renderDialog();
    fireEvent.change(screen.getByTestId('category-dialog-name'), { target: { value: 'Work' } });
    fireEvent.keyDown(screen.getByTestId('category-dialog-name'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('Work', { name: 'Work', description: '', active: true });
  });

  it('does not render when closed', () => {
    render(<CategoryDialog open={false} onClose={vi.fn()} category={null} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });

  describe('active-classify cap', () => {
    it('disables turning Auto-classify on once MAX_ACTIVE_CLASSIFY_CATEGORIES other categories are already active', async () => {
      const active = Array.from({ length: MAX_ACTIVE_CLASSIFY_CATEGORIES }, (_, i) =>
        makeCategory({ id: `c${i}`, autoClassifyActive: true }),
      );
      categoryList.push(...active);

      await renderDialog(); // new category — not itself in the active list
      expect(screen.getByLabelText('Auto-classify')).toBeDisabled();
    });

    it('does not disable the switch for a category that is already active itself (its own slot does not count against it)', async () => {
      const active = Array.from({ length: MAX_ACTIVE_CLASSIFY_CATEGORIES - 1 }, (_, i) =>
        makeCategory({ id: `c${i}`, autoClassifyActive: true }),
      );
      const self = makeCategory({ id: 'self', autoClassifyActive: true });
      categoryList.push(...active, self);

      await renderDialog({ category: self });
      expect(screen.getByLabelText('Auto-classify')).not.toBeDisabled();
    });
  });

  describe('no embeddings backend usable — hidden, not disabled', () => {
    it('hides the Auto-classify switch (Local mode, no model downloaded) and shows a hint instead', async () => {
      getSettings.mockResolvedValue(settingsSnapshot({ localEmbeddingsModelReady: false }));
      await renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
      expect(screen.getByTestId('category-dialog-no-embeddings-hint')).toBeInTheDocument();
    });

    it('hides the Auto-classify switch (API mode, Anthropic connection)', async () => {
      getSettings.mockResolvedValue(
        settingsSnapshot({ embeddingsProvider: 'api', apiType: 'anthropic', embeddingsModel: 'text-embedding-3-small' }),
      );
      await renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
    });

    it('hides the Auto-classify switch (API mode, no model typed)', async () => {
      getSettings.mockResolvedValue(
        settingsSnapshot({ embeddingsProvider: 'api', apiType: 'openai', embeddingsModel: '' }),
      );
      await renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
    });

    it('shows the switch again once a local model is ready', async () => {
      getSettings.mockResolvedValue(settingsSnapshot({ localEmbeddingsModelReady: false }));
      await renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();

      // The main process re-broadcasts readiness; the mounted view re-reads.
      getSettings.mockResolvedValue(settingsSnapshot({ localEmbeddingsModelReady: true }));
      await act(async () => {
        emitDataChanged({ domain: 'settings' });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.getByLabelText('Auto-classify')).toBeInTheDocument();
    });
  });

  describe('global auto-classify switch (Settings → Advanced) off', () => {
    it('hides the per-category switch and shows a distinct hint, even though embeddings are ready', async () => {
      getSettings.mockResolvedValue(settingsSnapshot({ autoClassifyEnabled: false }));
      await renderDialog();
      expect(screen.queryByLabelText('Auto-classify')).not.toBeInTheDocument();
      expect(screen.getByText('Auto-classify is turned off in Settings.')).toBeInTheDocument();
    });
  });
});

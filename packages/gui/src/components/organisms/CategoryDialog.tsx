import React, { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  TextField,
  Tooltip,
} from '@mui/material';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrdchat/constants';
import type { Category, CategoryContentInput } from '../../types';
import { useCategories } from '../../hooks/useCategories';
import { useSettings } from '../../hooks/useSettings';

export interface CategoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** null = create mode ("New Category"); otherwise edit mode ("Edit Category"). */
  category: Category | null;
  /** The parent decides create-vs-rename, toasts and closes the dialog. */
  onSubmit: (name: string, content: CategoryContentInput) => void;
}

/**
 * The ONE category create/edit dialog (dual mode, mirroring `AddMcpDialog`):
 * a thin wrapper around the keyed-remount form body. Closing unmounts the
 * body, and reopening (or switching create ↔ edit) remounts it — the fields
 * re-seed from the `useState` initializers, so no effect is needed.
 */
const CategoryDialog: React.FC<CategoryDialogProps> = ({ open, onClose, category, onSubmit }) => {
  if (!open) return null;
  return (
    <CategoryDialogForm key={category?.id ?? 'new'} onClose={onClose} category={category} onSubmit={onSubmit} />
  );
};

interface CategoryDialogFormProps {
  onClose: () => void;
  category: Category | null;
  onSubmit: (name: string, content: CategoryContentInput) => void;
}

const CategoryDialogForm: React.FC<CategoryDialogFormProps> = ({ onClose, category, onSubmit }) => {
  const { categories } = useCategories();
  const { apiType } = useSettings();
  const [name, setName] = useState(category?.name ?? '');
  const [description, setDescription] = useState(category?.description ?? '');
  const [active, setActive] = useState(category?.autoClassifyActive ?? false);

  // Other categories' active auto-classify — this category's own (if
  // editing) is excluded so re-saving it never counts against its own cap
  // slot.
  const otherActiveCount = categories.filter((c) => c.autoClassifyActive && c.id !== category?.id).length;
  const atCap = otherActiveCount >= MAX_ACTIVE_CLASSIFY_CATEGORIES;
  // Anthropic has no embeddings API at all (see
  // packages/electron/src/ipc/embeddings.ts) — auto-classify simply cannot
  // work regardless of the cap, so it's disabled outright rather than left
  // toggleable-but-silently-inert.
  const noEmbeddingsProvider = apiType === 'anthropic';
  const activeSwitchDisabled = noEmbeddingsProvider || (!active && atCap);
  const activeSwitchTooltip = noEmbeddingsProvider
    ? 'Requires an OpenAI-compatible connection — Anthropic has no embeddings API.'
    : activeSwitchDisabled
      ? `Maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories reached`
      : '';

  const submit = () => {
    if (!name.trim()) return;
    onSubmit(name.trim(), { name: name.trim(), description: description.trim(), active });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submit();
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{category ? 'Edit Category' : 'New Category'}</DialogTitle>
      <form onSubmit={handleSubmit}>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="Category name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
            inputProps={{ 'data-testid': 'category-dialog-name' }}
            sx={{ mt: 1 }}
          />

          <TextField
            fullWidth
            multiline
            minRows={2}
            label="Description (optional)"
            placeholder="e.g. client emails, inbox triage — not Slack or chat app questions"
            helperText="Helps distinguish this category from similarly-named ones when auto-classifying chats. The category name alone is enough to classify by — this is an extra signal, not a requirement."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            inputProps={{ 'data-testid': 'category-dialog-description' }}
            sx={{ mt: 2.5 }}
          />

          <Tooltip title={activeSwitchTooltip}>
            <FormControlLabel
              sx={{ display: 'block', mt: 2 }}
              control={
                <Switch
                  checked={active}
                  disabled={activeSwitchDisabled}
                  onChange={(e) => setActive(e.target.checked)}
                  inputProps={{ 'aria-label': 'Auto-classify' }}
                />
              }
              label="Auto-classify"
            />
          </Tooltip>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="contained" disabled={!name.trim()} data-testid="category-dialog-save">
            Save
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
};

export default CategoryDialog;

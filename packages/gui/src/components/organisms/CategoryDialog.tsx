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
  Typography,
} from '@mui/material';
import { MAX_ACTIVE_CLASSIFY_CATEGORIES } from '@lrd-chat/shared/constants';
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
  const { settings } = useSettings();
  const [name, setName] = useState(category?.name ?? '');
  const [description, setDescription] = useState(category?.description ?? '');

  // Other categories' active auto-classify — this category's own (if
  // editing) is excluded so re-saving it never counts against its own cap
  // slot.
  const otherActiveCount = categories.filter((c) => c.autoClassifyActive && c.id !== category?.id).length;
  const atCap = otherActiveCount >= MAX_ACTIVE_CLASSIFY_CATEGORIES;
  // No embeddings backend usable, OR the global auto-classify switch (Settings → Advanced)
  // is off — the switch is HIDDEN outright rather than shown disabled-with-tooltip, since
  // the user categorically cannot use it right now (this was an explicit correction: a
  // disabled control the user can never enable belongs off the screen, not greyed out on it).
  // Both derived in the main process (`SettingsSnapshot`) — unloaded reads as not ready.
  const embeddingsReady = settings?.embeddingsReady ?? false;
  const autoClassifyReady = settings?.autoClassifyActive ?? false;
  // A brand-new category defaults to Auto-classify ON whenever it's actually usable — an
  // existing category always keeps its saved value. Never defaults ON past the cap, since
  // that would propose a state the save is guaranteed to reject. `null` = the switch is
  // untouched, so the create-mode default is derived from the (async-loaded) settings on
  // every render instead of a one-shot initializer.
  const [active, setActive] = useState<boolean | null>(category ? category.autoClassifyActive : null);
  const activeEffective = active === null ? autoClassifyReady && !atCap : active;
  const activeSwitchDisabled = !activeEffective && atCap;
  const activeSwitchTooltip = activeSwitchDisabled ? `Maximum of ${MAX_ACTIVE_CLASSIFY_CATEGORIES} auto-classify categories reached` : '';

  const submit = () => {
    if (!name.trim()) return;
    onSubmit(name.trim(), { name: name.trim(), description: description.trim(), active: activeEffective });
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
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            inputProps={{ 'data-testid': 'category-dialog-description' }}
            sx={{ mt: 2.5 }}
          />

          {autoClassifyReady ? (
            <Tooltip title={activeSwitchTooltip}>
              <FormControlLabel
                sx={{ display: 'block', mt: 2 }}
                control={
                  <Switch
                    checked={activeEffective}
                    disabled={activeSwitchDisabled}
                    onChange={(e) => setActive(e.target.checked)}
                    inputProps={{ 'aria-label': 'Auto-classify' }}
                  />
                }
                label="Auto-classify"
              />
            </Tooltip>
          ) : (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }} data-testid="category-dialog-no-embeddings-hint">
              {embeddingsReady
                ? 'Auto-classify is turned off in Settings.'
                : 'Auto-classify needs an embeddings model set up in Settings first.'}
            </Typography>
          )}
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

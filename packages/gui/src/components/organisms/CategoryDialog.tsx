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
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { MAX_ACTIVE_CATEGORY_FILTERS } from '@lrdchat/constants';
import type { Category, CategoryFilterInput, CategoryFilterMatchMode } from '../../types';
import { useCategories } from '../../hooks/useCategories';

export interface CategoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** null = create mode ("New Category"); otherwise edit mode ("Edit Category"). */
  category: Category | null;
  /** The parent decides create-vs-rename, toasts and closes the dialog. */
  onSubmit: (name: string, filter: CategoryFilterInput) => void;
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
  onSubmit: (name: string, filter: CategoryFilterInput) => void;
}

const CategoryDialogForm: React.FC<CategoryDialogFormProps> = ({ onClose, category, onSubmit }) => {
  const { categories } = useCategories();
  const [name, setName] = useState(category?.name ?? '');
  const [phrasesInput, setPhrasesInput] = useState(category?.filter.phrases.join(', ') ?? '');
  const [matchMode, setMatchMode] = useState<CategoryFilterMatchMode>(category?.filter.matchMode ?? 'any');
  const [active, setActive] = useState(category?.filter.active ?? false);

  // Other categories' active filters — this category's own (if editing) is
  // excluded so re-saving it never counts against its own cap slot.
  const otherActiveCount = categories.filter((c) => c.filter.active && c.id !== category?.id).length;
  const atCap = otherActiveCount >= MAX_ACTIVE_CATEGORY_FILTERS;
  const activeSwitchDisabled = !active && atCap;

  const submit = () => {
    if (!name.trim()) return;
    const phrases = phrasesInput
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    onSubmit(name.trim(), { phrases, matchMode, active });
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
            label="Keyword filter"
            placeholder="React, React Native, JSX"
            helperText="Comma-separated words or phrases to auto-assign matching chats to this category."
            value={phrasesInput}
            onChange={(e) => setPhrasesInput(e.target.value)}
            inputProps={{ 'data-testid': 'category-dialog-phrases' }}
            sx={{ mt: 2.5 }}
          />

          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
            Match
          </Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={matchMode}
            onChange={(_e, value: CategoryFilterMatchMode | null) => value && setMatchMode(value)}
            sx={{ mt: 0.5 }}
          >
            <ToggleButton value="all" data-testid="category-dialog-match-mode-all">
              All phrases
            </ToggleButton>
            <ToggleButton value="any" data-testid="category-dialog-match-mode-any">
              Any phrase
            </ToggleButton>
          </ToggleButtonGroup>

          <Tooltip title={activeSwitchDisabled ? `Maximum of ${MAX_ACTIVE_CATEGORY_FILTERS} active filters reached` : ''}>
            <FormControlLabel
              sx={{ display: 'block', mt: 2 }}
              control={
                <Switch
                  checked={active}
                  disabled={activeSwitchDisabled}
                  onChange={(e) => setActive(e.target.checked)}
                  inputProps={{ 'aria-label': 'Active' }}
                />
              }
              label="Active"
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

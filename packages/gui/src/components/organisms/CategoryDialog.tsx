import React, { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import type { Category } from '../../types';

export interface CategoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** null = create mode ("New Category"); otherwise edit mode ("Edit Category"). */
  category: Category | null;
  /** The parent decides create-vs-rename, toasts and closes the dialog. */
  onSubmit: (name: string) => void;
}

/**
 * The ONE category create/edit dialog (dual mode, mirroring `AddMcpDialog`):
 * a thin wrapper around the keyed-remount form body. Closing unmounts the
 * body, and reopening (or switching create ↔ edit) remounts it — the field
 * re-seeds from the `useState` initializer, so no effect is needed.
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
  onSubmit: (name: string) => void;
}

const CategoryDialogForm: React.FC<CategoryDialogFormProps> = ({ onClose, category, onSubmit }) => {
  const [name, setName] = useState(category?.name ?? '');

  const submit = () => {
    if (!name.trim()) return;
    onSubmit(name.trim());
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

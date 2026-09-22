import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import type { Category } from '../../types';

export interface DeleteCategoryDialogProps {
  open: boolean;
  onClose: () => void;
  /** null → the dialog is closed (no render). */
  category: Category | null;
  sessionCount: number;
  onConfirm: (mode: 'with-sessions' | 'only') => void;
}

/**
 * Category delete confirmation. Empty category → a single destructive
 * Delete (`'only'` — nothing else can happen). Non-empty → the three-option
 * choice: Cancel / Delete category only (`'only'`, sessions survive and
 * return to the top level) / Delete category and chats (`'with-sessions'`).
 */
const DeleteCategoryDialog: React.FC<DeleteCategoryDialogProps> = ({
  open,
  onClose,
  category,
  sessionCount,
  onConfirm,
}) => {
  if (!category) return null;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Delete Category</DialogTitle>
      <DialogContent>
        <Typography sx={{ mt: 1 }}>
          {sessionCount === 0
            ? `Are you sure you want to delete category "${category.name}"?`
            : `Category "${category.name}" has ${sessionCount} ${sessionCount === 1 ? 'chat' : 'chats'}.`}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {sessionCount === 0 ? (
          <Button
            onClick={() => onConfirm('only')}
            variant="contained"
            color="error"
            data-testid="delete-category-confirm"
          >
            Delete
          </Button>
        ) : (
          <>
            <Button onClick={() => onConfirm('only')} data-testid="delete-category-only">
              Delete category only
            </Button>
            <Button
              onClick={() => onConfirm('with-sessions')}
              variant="contained"
              color="error"
              data-testid="delete-category-with-sessions"
            >
              Delete category and chats
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default DeleteCategoryDialog;

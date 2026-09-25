import React, { useState } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from '@mui/material';
import type { Category } from '../../types';

export interface ApplyCategoryFilterDialogProps {
  open: boolean;
  onClose: () => void;
  /** null → the dialog is closed (no render). */
  category: Category | null;
  /** Client-side count from the already-loaded session list (`s.categoryId === null`) — same "computed, not queried" pattern as `buildSessionGroups`. May be a session or two stale by confirm time; the backend always operates on live DB state and returns the authoritative result. */
  unassignedCount: number;
  onConfirm: (scope: { limit?: number }) => void;
}

/**
 * Scope-selection step for "Apply to existing sessions" (category menu,
 * shown only when the category's filter is active). Operates ONLY on
 * currently-unassigned sessions — categorized sessions are never touched.
 */
const ApplyCategoryFilterDialog: React.FC<ApplyCategoryFilterDialogProps> = ({
  open,
  onClose,
  category,
  unassignedCount,
  onConfirm,
}) => {
  const [scope, setScope] = useState<'all' | 'limit'>('all');
  const [limitInput, setLimitInput] = useState('');

  if (!category) return null;

  const limitValue = Number(limitInput);
  const limitValid = scope === 'all' || (Number.isInteger(limitValue) && limitValue > 0);

  const handleConfirm = () => {
    if (!limitValid) return;
    onConfirm(scope === 'limit' ? { limit: limitValue } : {});
    setScope('all');
    setLimitInput('');
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Apply Filter to Existing Sessions</DialogTitle>
      <DialogContent>
        <Typography sx={{ mt: 1 }}>
          Checks currently unassigned chats against "{category.name}"'s keyword filter. Chats already in a category are
          never touched.
        </Typography>
        <RadioGroup value={scope} onChange={(e) => setScope(e.target.value as 'all' | 'limit')} sx={{ mt: 1.5 }}>
          <FormControlLabel
            value="all"
            control={<Radio />}
            label={`All unassigned — ${unassignedCount}`}
            data-testid="apply-filter-dialog-all"
          />
          <FormControlLabel
            value="limit"
            control={<Radio />}
            label="Limit number of chats to"
            data-testid="apply-filter-dialog-limit"
          />
        </RadioGroup>
        {scope === 'limit' && (
          <TextField
            type="number"
            size="small"
            autoFocus
            value={limitInput}
            onChange={(e) => setLimitInput(e.target.value)}
            error={limitInput !== '' && !limitValid}
            inputProps={{ min: 1, 'data-testid': 'apply-filter-dialog-limit-input' }}
            sx={{ mt: 1, ml: 4, width: 120 }}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          onClick={handleConfirm}
          variant="contained"
          disabled={!limitValid || unassignedCount === 0}
          data-testid="apply-filter-dialog-confirm"
        >
          Apply
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ApplyCategoryFilterDialog;

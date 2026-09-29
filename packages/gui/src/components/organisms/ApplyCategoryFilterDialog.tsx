import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Typography } from '@mui/material';
import type { Category } from '../../types';

export interface ApplyCategoryFilterProgress {
  processed: number;
  total: number;
}

export interface ApplyCategoryFilterDialogProps {
  open: boolean;
  onClose: () => void;
  /** null → the dialog is closed (no render). */
  category: Category | null;
  /** Client-side count from the already-loaded session list (`s.categoryId === null`) — same "computed, not queried" pattern as `buildSessionGroups`. May be a session or two stale by confirm time; the backend always operates on live DB state and returns the authoritative result. */
  unassignedCount: number;
  /** null → awaiting confirmation. Non-null → a batch run is in flight; the dialog shows progress and can no longer be dismissed. */
  progress: ApplyCategoryFilterProgress | null;
  onConfirm: () => void;
}

/**
 * Threshold-gated confirmation for "Execute filter" (category menu, shown
 * only when the category has auto-classify active and the unassigned count
 * exceeds `CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD` — a smaller count
 * applies directly with no dialog). Operates ONLY on currently-unassigned
 * sessions — categorized sessions are never touched. A session is assigned
 * to this category only when it's that session's best match among ALL
 * active categories, not merely "does it clear this one's own bar".
 */
const ApplyCategoryFilterDialog: React.FC<ApplyCategoryFilterDialogProps> = ({
  open,
  onClose,
  category,
  unassignedCount,
  progress,
  onConfirm,
}) => {
  if (!category) return null;

  return (
    <Dialog open={open} onClose={() => !progress && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>Execute Filter</DialogTitle>
      <DialogContent>
        {progress ? (
          <>
            <Typography sx={{ mt: 1, mb: 1.5 }}>
              Classifying chats for "{category.name}"… {progress.processed} of {progress.total}
            </Typography>
            <LinearProgress
              variant="determinate"
              // Clamped: the client-side `total` snapshot can be a session or
              // two behind live DB state by the time a long batch run
              // finishes, so `processed` could edge past it.
              value={Math.min(100, (progress.processed / progress.total) * 100)}
              data-testid="apply-filter-dialog-progress"
            />
          </>
        ) : (
          <Typography sx={{ mt: 1 }}>
            Check {unassignedCount} unassigned chats for a match with "{category.name}"? This may take a moment.
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        {!progress && (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button onClick={onConfirm} variant="contained" disabled={unassignedCount === 0} data-testid="apply-filter-dialog-confirm">
              Confirm
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default ApplyCategoryFilterDialog;

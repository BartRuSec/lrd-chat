import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Typography } from '@mui/material';

export interface ApplyCategoryFilterProgress {
  processed: number;
  total: number;
}

export interface ApplyCategoryFilterDialogProps {
  open: boolean;
  onClose: () => void;
  /** Client-side count from the already-loaded session list (`s.categoryId === null`) — same "computed, not queried" pattern as `buildSessionGroups`. May be a session or two stale by confirm time; the backend always operates on live DB state and returns the authoritative result. */
  unassignedCount: number;
  /** null → awaiting confirmation. Non-null → a batch run is in flight; the dialog shows progress and can no longer be dismissed. */
  progress: ApplyCategoryFilterProgress | null;
  onConfirm: () => void;
}

/**
 * Threshold-gated confirmation for "Autoclassify" (shown only when the unassigned count exceeds
 * `CATEGORY_CLASSIFY_APPLY_CONFIRM_THRESHOLD` — a smaller count applies directly with no dialog).
 * Operates ONLY on currently-unassigned sessions — categorized sessions are never touched. Each
 * session is assigned to its single best-matching active category.
 */
const ApplyCategoryFilterDialog: React.FC<ApplyCategoryFilterDialogProps> = ({
  open,
  onClose,
  unassignedCount,
  progress,
  onConfirm,
}) => {
  return (
    <Dialog open={open} onClose={() => !progress && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>Autoclassify</DialogTitle>
      <DialogContent>
        {progress ? (
          <>
            <Typography sx={{ mt: 1, mb: 1.5 }}>
              Classifying chats… {progress.processed} of {progress.total}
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
            Check {unassignedCount} unassigned chats against your Auto-classify categories? This may take a moment.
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

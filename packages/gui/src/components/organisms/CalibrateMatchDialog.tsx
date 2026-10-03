import React from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Typography } from '@mui/material';
import type { CalibrationOutcome } from '../../types';

export interface CalibrateMatchDialogProps {
  open: boolean;
  onClose: () => void;
  /** True while the test is running — dialog can't be dismissed. */
  running: boolean;
  /** 'error' on an unexpected failure; null before the first run completes. */
  outcome: CalibrationOutcome | 'error' | null;
  currentThreshold: number;
  currentMargin: number;
  onApply: (threshold: number, margin: number) => void;
}

const StatRow: React.FC<{ label: string; current: number | string; proposed: number | string }> = ({ label, current, proposed }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 0.5 }}>
    <Typography variant="body2" sx={{ flexGrow: 1 }}>
      {label}
    </Typography>
    <Typography variant="body2" sx={{ width: 90, textAlign: 'right' }}>
      {current}
    </Typography>
    <Typography variant="body2" sx={{ width: 90, textAlign: 'right', fontWeight: 600 }}>
      {proposed}
    </Typography>
  </Box>
);

/**
 * "Suggest threshold/margin from my data" — a read-only leave-one-out calibration test run over
 * the user's own already-categorized chats (see `packages/electron/src/classification/matchCalibration.ts`).
 * Shows current vs. proposed settings' effect on that same labeled set before asking to apply.
 */
const CalibrateMatchDialog: React.FC<CalibrateMatchDialogProps> = ({
  open,
  onClose,
  running,
  outcome,
  currentThreshold,
  currentMargin,
  onApply,
}) => {
  const result = outcome !== 'error' && outcome?.eligible ? outcome.result : null;

  return (
    <Dialog open={open} onClose={() => !running && onClose()} maxWidth="sm" fullWidth>
      <DialogTitle>Suggest match settings from my data</DialogTitle>
      <DialogContent>
        {running && (
          <>
            <Typography sx={{ mt: 1, mb: 1.5 }}>Testing against your already-categorized chats…</Typography>
            <LinearProgress data-testid="calibrate-dialog-progress" />
          </>
        )}

        {!running && outcome === 'error' && (
          <Typography sx={{ mt: 1 }} color="error">
            The test failed to run. Make sure your embeddings backend is set up and try again.
          </Typography>
        )}

        {!running && outcome !== 'error' && outcome && !outcome.eligible && (
          <Typography sx={{ mt: 1 }}>
            Not enough categorized chats yet to run this test. Categorize more chats into at least two categories, then try again.
          </Typography>
        )}

        {!running && result && (
          <Box sx={{ mt: 1 }}>
            <Typography sx={{ mb: 1.5 }}>
              Tested against {result.sampleSize} already-categorized chats, each re-scored as if it weren't in its category yet.
            </Typography>
            <Box sx={{ display: 'flex', gap: 2, fontWeight: 600, borderBottom: 1, borderColor: 'divider', pb: 0.5 }}>
              <Typography variant="body2" sx={{ flexGrow: 1 }}>
                &nbsp;
              </Typography>
              <Typography variant="body2" sx={{ width: 90, textAlign: 'right' }}>
                Current
              </Typography>
              <Typography variant="body2" sx={{ width: 90, textAlign: 'right' }}>
                Proposed
              </Typography>
            </Box>
            <StatRow label="Threshold" current={currentThreshold.toFixed(3)} proposed={result.proposedThreshold.toFixed(3)} />
            {/* 4 decimals, not 3 — real margins cluster around 0.005-0.01; 3 decimals would hide the difference that actually matters. */}
            <StatRow label="Margin" current={currentMargin.toFixed(4)} proposed={result.proposedMargin.toFixed(4)} />
            <Box sx={{ mt: 1.5 }}>
              <StatRow label="Would classify correctly" current={result.current.correct} proposed={result.proposed.correct} />
              <StatRow label="Would classify WRONG" current={result.current.wrong} proposed={result.proposed.wrong} />
              <StatRow label="Would stay unclassified" current={result.current.skipped} proposed={result.proposed.skipped} />
            </Box>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        {!running && (
          <>
            <Button onClick={onClose}>{result ? 'Dismiss' : 'OK'}</Button>
            {result && (
              <Button
                onClick={() => onApply(result.proposedThreshold, result.proposedMargin)}
                variant="contained"
                data-testid="calibrate-dialog-apply"
              >
                Apply
              </Button>
            )}
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default CalibrateMatchDialog;

import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';

export interface SwitchEmbeddingsModelDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** Sessions currently sitting in an active auto-classify category — every one needs re-embedding under the new model/provider/dtype. */
  affectedSessionCount: number;
}

/**
 * Confirmation before switching the local embedding model, model id, or Local/API provider,
 * shown only when `EMBEDDINGS_MODEL_SWITCH_CONFIRM_THRESHOLD` already-categorized sessions exist
 * — below that, the switch applies immediately (same performance-gate reasoning as
 * `ApplyCategoryFilterDialog`). A switch changes the `embedding_model` key every category's
 * centroid is compared against, which silently excludes every category from classification until
 * each one's centroid is rebuilt in the BACKGROUND (`ensureCategoryEmbeddings`), the next time a
 * chat or Autoclassify run touches it — there's no progress indicator for that today, so this is
 * the one chance to warn before committing to it.
 */
const SwitchEmbeddingsModelDialog: React.FC<SwitchEmbeddingsModelDialogProps> = ({ open, onClose, onConfirm, affectedSessionCount }) => {
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Switch embeddings model?</DialogTitle>
      <DialogContent>
        <Typography sx={{ mt: 1 }}>
          You have {affectedSessionCount} chats already sorted into auto-classify categories. Switching invalidates all of
          their category matching, which gets rebuilt automatically in the background the next time you chat or run
          Autoclassify — for this many chats that can take a while, and those categories won&apos;t correctly auto-classify
          new chats until it finishes.
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={onConfirm} variant="contained" color="warning" data-testid="switch-embeddings-model-confirm">
          Switch anyway
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default SwitchEmbeddingsModelDialog;

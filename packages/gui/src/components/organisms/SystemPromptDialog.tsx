import React, { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import CodeEditor from '../atoms/CodeEditor';

export interface SystemPromptDialogProps {
  open: boolean;
  onClose: () => void;
  value: string;
  onSave: (next: string) => void;
}

/**
 * System Prompt editor dialog — a thin wrapper mirroring `CategoryDialog`:
 * closing unmounts the body, so reopening re-seeds the draft from `value`
 * without an effect. Save pushes the draft to the caller; Cancel discards it.
 */
const SystemPromptDialog: React.FC<SystemPromptDialogProps> = ({ open, onClose, value, onSave }) => {
  if (!open) return null;
  return <SystemPromptDialogForm value={value} onClose={onClose} onSave={onSave} />;
};

interface SystemPromptDialogFormProps {
  value: string;
  onClose: () => void;
  onSave: (next: string) => void;
}

const SystemPromptDialogForm: React.FC<SystemPromptDialogFormProps> = ({ value, onClose, onSave }) => {
  const [draft, setDraft] = useState(value);

  const handleSave = () => {
    onSave(draft);
    onClose();
  };

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>Edit System Prompt</DialogTitle>
      <DialogContent>
        <CodeEditor
          language="markdown"
          value={draft}
          onChange={setDraft}
          ariaLabel="System Prompt"
          minHeight="320px"
          data-testid="system-prompt-editor"
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={handleSave} data-testid="system-prompt-dialog-save">
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default SystemPromptDialog;

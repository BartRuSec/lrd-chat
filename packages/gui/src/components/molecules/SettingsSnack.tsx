import React from 'react';
import { Box, Button, Alert, Snackbar } from '@mui/material';

export interface SettingsSnackbarState {
  open: boolean;
  message: string;
  severity: 'success' | 'error';
}

interface SettingsSnackProps {
  onReset: () => void;
  snackbar: SettingsSnackbarState;
  onSnackbarClose: () => void;
}

/** The settings panel's Reset button + panel-level snackbar/Alert (controlled). */
const SettingsSnack: React.FC<SettingsSnackProps> = ({ onReset, snackbar, onSnackbarClose }) => (
  <>
    <Box sx={{ display: 'flex', gap: 1 }}>
      <Button variant="outlined" onClick={onReset} sx={{ flexGrow: 1 }}>
        Reset
      </Button>
    </Box>

    <Snackbar
      open={snackbar.open}
      autoHideDuration={3000}
      onClose={onSnackbarClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
    >
      <Alert severity={snackbar.severity} onClose={onSnackbarClose} sx={{ width: '100%' }}>
        {snackbar.message}
      </Alert>
    </Snackbar>
  </>
);

export default SettingsSnack;

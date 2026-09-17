import React from 'react';
import { Box, Button, Typography } from '@mui/material';

interface ConnectionHintProps {
  onOpenSettings: () => void;
  onRetry: () => void;
}

/** "Not connected to the AI backend" hint with Open Settings / Retry shortcuts. */
const ConnectionHint: React.FC<ConnectionHintProps> = ({ onOpenSettings, onRetry }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mr: 1 }}>
    <Typography variant="caption" color="warning.main">
      Not connected to the AI backend
    </Typography>
    <Button size="small" variant="text" onClick={onOpenSettings}>
      Open Settings
    </Button>
    <Button
      size="small"
      variant="text"
      onClick={onRetry}
    >
      Retry
    </Button>
  </Box>
);

export default ConnectionHint;

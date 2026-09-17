import React from 'react';
import { Box, Button, Chip, Typography } from '@mui/material';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import type { ArtifactEvent } from '../../types';
import { formatBytes } from '../../utils/contentParts';

interface ArtifactRowProps {
  artifact: ArtifactEvent;
  isBusy: boolean;
  onSave: (path: string, filename: string) => void;
  onAttach: (path: string, mimeType: string) => void;
}

/**
 * One artifact row: file chip + size + "Save as…"/"Attach" actions. The file
 * stays where the MCP tool wrote it — "Save as…" copies it somewhere the user
 * picks, "Attach" feeds it back in as a normal attachment.
 */
const ArtifactRow: React.FC<ArtifactRowProps> = ({ artifact, isBusy, onSave, onAttach }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
    <Chip
      size="small"
      icon={<InsertDriveFileIcon fontSize="small" />}
      label={artifact.filename}
      variant="outlined"
    />
    <Typography variant="caption" color="text.secondary">
      {formatBytes(artifact.size)}
    </Typography>
    <Button
      size="small"
      disabled={isBusy}
      onClick={() => onSave(artifact.path, artifact.filename)}
    >
      Save as…
    </Button>
    <Button
      size="small"
      disabled={isBusy}
      onClick={() => onAttach(artifact.path, artifact.mimeType)}
    >
      Attach
    </Button>
  </Box>
);

export default ArtifactRow;

import React, { useState } from 'react';
import { Box, Button, Chip, Typography } from '@mui/material';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import { useChatStore } from '../stores/chatStore';
import { formatBytes } from '../utils/contentParts';

/**
 * Files an MCP tool produced during the answer (the `docx → pdf` case). The
 * file stays where the tool wrote it; "Save as…" copies it somewhere the user
 * picks, "Attach" feeds it back in as a normal attachment.
 */
const ArtifactList: React.FC = () => {
  const artifacts = useChatStore((s) => s.artifacts);
  const addPendingFiles = useChatStore((s) => s.addPendingFiles);
  const [busy, setBusy] = useState<string | null>(null);

  if (artifacts.length === 0) return null;

  const save = async (path: string, filename: string): Promise<void> => {
    setBusy(path);
    try {
      await window.electron?.saveArtifact?.(path, filename);
    } finally {
      setBusy(null);
    }
  };

  // Stages the file in the composer — the user still writes the message and
  // decides when to send. Sending here would fire a turn with no question.
  const attach = async (path: string, mimeType: string): Promise<void> => {
    setBusy(path);
    try {
      const file = await window.electron?.readArtifact?.(path);
      if (file) addPendingFiles([new File([file.data as BlobPart], file.name, { type: mimeType })]);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box data-testid="artifact-list" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, px: 1, pb: 1 }}>
      {artifacts.map((artifact) => (
        <Box key={artifact.path} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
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
            disabled={busy === artifact.path}
            onClick={() => void save(artifact.path, artifact.filename)}
          >
            Save as…
          </Button>
          <Button
            size="small"
            disabled={busy === artifact.path}
            onClick={() => void attach(artifact.path, artifact.mimeType)}
          >
            Attach
          </Button>
        </Box>
      ))}
    </Box>
  );
};

export default ArtifactList;

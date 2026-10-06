import React, { useState } from 'react';
import { Box } from '@mui/material';
import { useChatStore } from '../../stores/chatStore';
import ArtifactRow from '../atoms/ArtifactRow';
import type { ArtifactEvent } from '../../types';
import { eventsChannel } from '../../utils/eventsChannel';

interface ArtifactListProps {
  /** Files this turn's tools produced. */
  artifacts: ArtifactEvent[];
}

/**
 * Files an MCP tool produced during the answer (the `docx → pdf` case). The
 * file stays where the tool wrote it; "Save as…" copies it somewhere the user
 * picks, "Attach" feeds it back in as a normal attachment.
 */
const ArtifactList: React.FC<ArtifactListProps> = ({ artifacts }) => {
  const addPendingFiles = useChatStore((s) => s.addPendingFiles);
  const [busy, setBusy] = useState<string | null>(null);

  if (artifacts.length === 0) return null;

  const save = async (path: string, filename: string): Promise<void> => {
    setBusy(path);
    try {
      await eventsChannel().saveArtifact(path, filename);
    } finally {
      setBusy(null);
    }
  };

  // Stages the file in the composer — the user still writes the message and
  // decides when to send. Sending here would fire a turn with no question.
  const attach = async (path: string, mimeType: string): Promise<void> => {
    setBusy(path);
    try {
      const file = await eventsChannel().readArtifact(path);
      if (file) addPendingFiles([new File([file.data as BlobPart], file.name, { type: mimeType })]);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Box data-testid="artifact-list" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, pt: 1 }}>
      {artifacts.map((artifact) => (
        <ArtifactRow
          key={artifact.path}
          artifact={artifact}
          isBusy={busy === artifact.path}
          onSave={(path, filename) => void save(path, filename)}
          onAttach={(path, mimeType) => void attach(path, mimeType)}
        />
      ))}
    </Box>
  );
};

export default ArtifactList;

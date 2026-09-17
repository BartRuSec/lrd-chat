import React from 'react';
import { Box, IconButton, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';

interface PendingAttachmentChipsProps {
  files: File[];
  onRemove: (index: number) => void;
}

/** The pending-attachment preview row above the composer. */
const PendingAttachmentChips: React.FC<PendingAttachmentChipsProps> = ({ files, onRemove }) => {
  if (files.length === 0) return null;
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', px: 0.5, pt: 0.25 }}>
      {files.map((file, index) => (
        <Box
          key={`${file.name}-${index}`}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.25,
            maxWidth: 200,
            pl: 1,
            pr: 0.25,
            py: 0.25,
            borderRadius: 999,
            backgroundColor: 'action.hover',
            border: 1,
            borderColor: 'divider',
          }}
        >
          <Typography variant="caption" noWrap sx={{ minWidth: 0, color: '#e0e0e0' }}>
            {file.name}
          </Typography>
          <IconButton
            size="small"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove(index)}
            sx={{
              p: 0.25,
              flexShrink: 0,
              color: 'text.secondary',
              '&:hover': { color: 'text.primary', backgroundColor: 'action.selected' },
            }}
          >
            <CloseIcon sx={{ fontSize: 14 }} />
          </IconButton>
        </Box>
      ))}
    </Box>
  );
};

export default PendingAttachmentChips;

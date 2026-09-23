import React from 'react';
import { Box, Typography, LinearProgress, CircularProgress } from '@mui/material';

interface StreamingIndicatorProps {
  thinking?: boolean;
  generating?: boolean;
  backgroundGenerating?: boolean;
}

const StreamingIndicator: React.FC<StreamingIndicatorProps> = ({
  thinking = false,
  generating = false,
  backgroundGenerating = false,
}) => {
  // Priority order: thinking > generating > backgroundGenerating > idle
  const state = thinking ? 'thinking' : generating ? 'generating' : backgroundGenerating ? 'backgroundGenerating' : 'idle';

  const labelMap = {
    thinking: 'Thinking...',
    generating: 'Generating...',
    backgroundGenerating: 'Generating in background...',
    idle: '',
  };

  if (state === 'idle') return null;

  return (
    <Box
      sx={{
        px: 2,
        py: 0.5,
         backgroundColor: 'background.paper',
         borderTop: 1,
         borderColor: 'divider',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <CircularProgress size={14} thickness={5} sx={{ color: 'text.secondary', flexShrink: 0 }} />
        <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
          {labelMap[state]}
        </Typography>
        <Box sx={{ width: '100%' }}>
          <LinearProgress
            sx={{
              height: 4,
              borderRadius: 2,
               backgroundColor: 'action.hover',
              '& .MuiLinearProgress-bar': {
                borderRadius: 2,
              },
            }}
          />
        </Box>
      </Box>
    </Box>
  );
};

export default StreamingIndicator;

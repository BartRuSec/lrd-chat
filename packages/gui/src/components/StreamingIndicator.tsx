import React from 'react';
import { Box, Typography, LinearProgress } from '@mui/material';
import PendingActionsIcon from '@mui/icons-material/PendingActions';
import AutorenewIcon from '@mui/icons-material/Autorenew';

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

  const iconMap = {
    thinking: <PendingActionsIcon sx={{ color: 'text.secondary', animation: 'spin 2s linear infinite', fontSize: '1rem' }} />,
    generating: <AutorenewIcon sx={{ color: 'text.secondary', animation: 'spin 2s linear infinite', fontSize: '1rem' }} />,
    backgroundGenerating: <AutorenewIcon sx={{ color: 'text.secondary', animation: 'spin 2s linear infinite', fontSize: '1rem' }} />,
    idle: null,
  };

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
        {iconMap[state]}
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
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </Box>
  );
};

export default StreamingIndicator;

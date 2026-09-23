import React from 'react';
import { Box, CircularProgress } from '@mui/material';

interface SessionBadgesProps {
  isActiveGenerating: boolean;
  isBackgroundGenerating: boolean;
  hasPendingResponse: boolean;
}

/**
 * The three per-session row badges: active-generating (spinner), background-
 * generating (blue spinner) and the pending-response green dot. Renders
 * nothing when no flag is set.
 */
const SessionBadges: React.FC<SessionBadgesProps> = ({
  isActiveGenerating,
  isBackgroundGenerating,
  hasPendingResponse,
}) => {
  if (!isActiveGenerating && !isBackgroundGenerating && !hasPendingResponse) return null;
  return (
    <>
      {isActiveGenerating && (
        <CircularProgress
          size={14}
          thickness={5}
          sx={{ color: 'text.secondary', flexShrink: 0 }}
          data-testid="session-generating-spinner"
        />
      )}
      {isBackgroundGenerating && (
        <CircularProgress
          size={14}
          thickness={5}
          sx={{ color: '#1976d2', flexShrink: 0 }}
          data-testid="session-generating-spinner"
        />
      )}
      {hasPendingResponse && (
        <Box
          data-testid="pending-response-dot"
          sx={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            backgroundColor: '#4caf50',
            flexShrink: 0,
          }}
        />
      )}
    </>
  );
};

export default SessionBadges;

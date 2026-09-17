import React from 'react';
import { Box } from '@mui/material';
import SyncAltIcon from '@mui/icons-material/SyncAlt';

interface SessionBadgesProps {
  isActiveGenerating: boolean;
  isBackgroundGenerating: boolean;
  hasPendingResponse: boolean;
}

/**
 * The three per-session row badges: active-generating (spinning sync icon),
 * background-generating (blue spinning sync icon) and the pending-response
 * green dot. Renders nothing when no flag is set. Owns the `spin` keyframes —
 * a name-based global animation, safe to define per component.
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
        <SyncAltIcon sx={{ fontSize: '1rem', color: 'text.secondary', flexShrink: 0, animation: 'spin 2s linear infinite' }} data-testid="SyncAltIcon" />
      )}
      {isBackgroundGenerating && (
        <SyncAltIcon sx={{ fontSize: '1rem', color: '#1976d2', flexShrink: 0, animation: 'spin 2s linear infinite' }} data-testid="SyncAltIcon" />
      )}
      {hasPendingResponse && (
        <Box sx={{
          width: 8,
          height: 8,
          borderRadius: '50%',
          backgroundColor: '#4caf50',
          flexShrink: 0,
        }} />
      )}
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </>
  );
};

export default SessionBadges;

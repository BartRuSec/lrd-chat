import React from 'react';
import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { BackgroundGenerationToast } from '../../types';

interface BackgroundGenerationToastProps {
  toast: BackgroundGenerationToast | null;
  onClick: () => void;
}

/**
 * The two background-generation notifications: the green "Background response
 * ready" bar (non-error toast) and the toast box (error or ready). Both are
 * click-through to the owning session. Returns null when there is no toast.
 */
const BackgroundGenerationToast: React.FC<BackgroundGenerationToastProps> = ({ toast, onClick }) => {
  if (!toast) return null;
  return (
    <>
      {/* Background response ready indicator — shows when there's a non-error background toast */}
      {!toast.isError && (
        <Box
          sx={{
            px: 2,
            py: 0.75,
            backgroundColor: (theme) => alpha(theme.palette.success.main, 0.12),
            borderTop: 1,
            borderColor: 'success.main',
            cursor: 'pointer',
          }}
          onClick={onClick}
        >
          <Typography variant="body2" sx={{ color: 'success.contrastText' }}>
            Background response ready — click to view
          </Typography>
        </Box>
      )}

      {/* Background generation toast */}
      <Box
        sx={{
          px: 2,
          py: 1,
          backgroundColor: toast.isError ? '#b71c1c22' : '#1565c022',
          borderTop: '1px solid #333',
          cursor: 'pointer',
        }}
        onClick={onClick}
      >
        <Typography variant="body2" sx={{ color: toast.isError ? '#ef9a9a' : '#90caf9' }}>
          {toast.isError
            ? `Background generation failed for "${toast.sessionName}"`
            : `Response for "${toast.sessionName}" is ready. Click to view.`}
        </Typography>
      </Box>
    </>
  );
};

export default BackgroundGenerationToast;

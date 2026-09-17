import React from 'react';
import { Box, Paper, Typography } from '@mui/material';

interface SettingsSectionProps {
  title: string;
  /** Optional trailing action (e.g. the "Add Server" button) in the header row. */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/** Derives the section's stable data-testid from its title. */
export const sectionTestId = (title: string): string =>
  `settings-section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

/**
 * Shared bordered section card — the single source of the unified settings
 * section styling (bordered MUI Paper + h6 title + optional action slot +
 * children). Every settings section renders as one of these.
 */
const SettingsSection: React.FC<SettingsSectionProps> = ({ title, action, children }) => {
  return (
    <Paper
      elevation={0}
      data-testid={sectionTestId(title)}
      sx={{
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        p: 2,
        mb: 2,
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          mb: 1,

        }}
      >
        <Typography variant="h6" color="text.secondary">
          {title}
        </Typography>
        
        {action}
      </Box>
      {children}
    </Paper>
  );
};

export default SettingsSection;

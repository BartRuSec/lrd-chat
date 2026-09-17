import React from 'react';
import { FormControlLabel, Switch, Typography } from '@mui/material';
import { useSettings } from '../../hooks/useSettings';
import SettingsSection from '../atoms/SettingsSection';

/**
 * The single attachment decision worth asking the user about: whether the
 * model is told where a file sits on disk.
 *
 * Everything else is automatic — which MCP tool can read which file type is
 * detected, not configured. The per-server opt-out lives with the server, in
 * the MCP Servers section.
 */
const AttachmentsSection: React.FC = () => {
  const { exposeAttachmentPaths, updateSetting } = useSettings();

  return (
    <SettingsSection title="Attachments">
      <FormControlLabel
        control={
          <Switch
            checked={exposeAttachmentPaths ?? true}
            onChange={(e) => updateSetting('exposeAttachmentPaths', e.target.checked)}
            inputProps={{ 'aria-label': 'Tell the model where files are' }}
          />
        }
        label="Tell the model where files are"
      />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        Lets you ask the model to run a tool on an attached file. Its path — including your home
        directory — is sent to your configured backend.
      </Typography>
    </SettingsSection>
  );
};

export default AttachmentsSection;

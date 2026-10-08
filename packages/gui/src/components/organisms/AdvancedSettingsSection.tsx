import React from 'react';
import { FormControlLabel, Switch } from '@mui/material';
import { useSettings } from '../../hooks/useSettings';
import SettingsSection from '../atoms/SettingsSection';
import InfoTooltip from '../atoms/InfoTooltip';

/**
 * Settings worth surfacing but not part of the everyday generation
 * parameters: whether the model is told where an attached file sits on
 * disk, and whether the composer offers a per-message reasoning toggle.
 *
 * Everything about attachments beyond the path decision is automatic —
 * which MCP tool can read which file type is detected, not configured. The
 * per-server opt-out lives with the server, in the MCP Servers section.
 */
const AdvancedSettingsSection: React.FC = () => {
  const { settings, update: updateSetting } = useSettings();
  const exposeAttachmentPaths = settings?.exposeAttachmentPaths;
  const reasoningControlEnabled = settings?.reasoningControlEnabled;

  return (
    <SettingsSection title="Advanced">
      <FormControlLabel
        control={
          <Switch
            checked={exposeAttachmentPaths ?? true}
            onChange={(e) => updateSetting('exposeAttachmentPaths', e.target.checked)}
            inputProps={{ 'aria-label': 'Tell the model where files are' }}
          />
        }
        label={
          <>
            Tell the model where files are
            <InfoTooltip title="Lets you ask the model to run a tool on an attached file. Its path — including your home directory — is sent to your configured backend." />
          </>
        }
      />

      <FormControlLabel
        sx={{ display: 'block' }}
        control={
          <Switch
            checked={reasoningControlEnabled ?? false}
            onChange={(e) => updateSetting('reasoningControlEnabled', e.target.checked)}
            inputProps={{ 'aria-label': 'Allow toggling reasoning per message' }}
          />
        }
        label={
          <>
            Allow reasoning on/off per message
            <InfoTooltip title="Adds a toggle next to the message box to turn the model's reasoning on or off for that message. Not every model supports this — unsupported models simply ignore it." />
          </>
        }
      />
    </SettingsSection>
  );
};

export default AdvancedSettingsSection;

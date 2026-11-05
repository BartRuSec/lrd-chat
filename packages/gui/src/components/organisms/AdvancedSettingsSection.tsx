import React, { useState } from 'react';
import { Box, Button, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import { DEFAULT_MCP_ENV_BLOCKLIST } from '@lrd-chat/shared/constants';
import { useSettings } from '../../hooks/useSettings';
import SettingsSection from '../atoms/SettingsSection';
import InfoTooltip from '../atoms/InfoTooltip';

/**
 * Settings worth surfacing but not part of the everyday generation
 * parameters: whether the model is told where an attached file sits on
 * disk, and whether the composer offers a per-message reasoning toggle.
 *
 * The environment blocklist decides which variables of the app's environment
 * (which includes the login-shell one) are withheld from stdio MCP servers.
 *
 * Everything about attachments beyond the path decision is automatic —
 * which MCP tool can read which file type is detected, not configured. The
 * per-server opt-out lives with the server, in the MCP Servers section.
 */
const AdvancedSettingsSection: React.FC = () => {
  const { settings, update: updateSetting } = useSettings();
  const exposeAttachmentPaths = settings?.exposeAttachmentPaths;
  const reasoningControlEnabled = settings?.reasoningControlEnabled;
  const storedBlocklist = settings?.mcpEnvBlocklist ?? DEFAULT_MCP_ENV_BLOCKLIST;

  // Draft text follows the stored value whenever the main process changes it
  // (load, reset, another window) — adjusted during render, not in an effect.
  const [blocklist, setBlocklist] = useState(storedBlocklist);
  const [seenBlocklist, setSeenBlocklist] = useState(storedBlocklist);
  if (seenBlocklist !== storedBlocklist) {
    setSeenBlocklist(storedBlocklist);
    setBlocklist(storedBlocklist);
  }

  const saveBlocklist = (value: string): void => {
    if (value !== storedBlocklist) updateSetting('mcpEnvBlocklist', value);
  };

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

      <Box sx={{ mt: 2 }}>
        <Typography variant="body2" sx={{ mb: 0.5 }}>
          MCP environment blocklist
          <InfoTooltip title="Comma-separated variable names withheld from stdio MCP servers. * matches any characters (AWS_*). A server's own env still wins." />
        </Typography>
        <TextField
          fullWidth
          multiline
          minRows={2}
          size="small"
          value={blocklist}
          onChange={(e) => setBlocklist(e.target.value)}
          onBlur={() => saveBlocklist(blocklist)}
          inputProps={{ 'aria-label': 'MCP environment blocklist' }}
        />
        <Button
          size="small"
          sx={{ mt: 0.5 }}
          disabled={storedBlocklist === DEFAULT_MCP_ENV_BLOCKLIST && blocklist === DEFAULT_MCP_ENV_BLOCKLIST}
          onClick={() => {
            setBlocklist(DEFAULT_MCP_ENV_BLOCKLIST);
            saveBlocklist(DEFAULT_MCP_ENV_BLOCKLIST);
          }}
        >
          Reset to default
        </Button>
      </Box>
    </SettingsSection>
  );
};

export default AdvancedSettingsSection;

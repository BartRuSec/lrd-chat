import React, { useEffect, useState } from 'react';
import { Box, FormControlLabel, Switch, Typography } from '@mui/material';
import type { FileHandler } from '../types';
import { useSettings } from '../hooks/useSettings';
import { useMcpStore } from '../stores/mcpStore';
import SettingsSection from './SettingsSection';

const handlerKey = (handler: FileHandler): string => `${handler.serverId}::${handler.toolName}`;

/**
 * Attachment handling: whether a detected MCP tool runs on a file before it
 * reaches the model, and whether the model is told where the file is.
 *
 * The mapping itself is not editable — handlers are detected from connected
 * servers. A per-row switch is the one override: without it there is no
 * recourse when the heuristic picks the wrong tool, short of disconnecting
 * the server.
 */
const AttachmentsSection: React.FC = () => {
  const { autoPreprocess, exposeAttachmentPaths, disabledFileHandlers, updateSetting } = useSettings();
  // A stable key rather than the Map itself: the store replaces the Map on
  // every status poll, so depending on its identity would re-detect every
  // 1.5s while any server is still connecting.
  const connectedKey = useMcpStore((s) =>
    [...s.statuses.values()]
      .filter((status) => status.status === 'connected')
      .map((status) => status.serverId)
      .sort()
      .join(','),
  );
  const [handlers, setHandlers] = useState<FileHandler[]>([]);

  const disabled = disabledFileHandlers ?? [];

  // Re-detect whenever a server connects or disconnects. Detection is an
  // async IPC round-trip, so the state update never lands synchronously.
  useEffect(() => {
    let cancelled = false;
    const refresh = async (): Promise<void> => {
      try {
        const detected = await window.electron?.detectFileHandlers?.();
        if (!cancelled) setHandlers(detected ?? []);
      } catch {
        if (!cancelled) setHandlers([]);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
    };
  }, [connectedKey]);

  const toggleHandler = (handler: FileHandler, enabled: boolean): void => {
    const key = handlerKey(handler);
    updateSetting(
      'disabledFileHandlers',
      enabled ? disabled.filter((entry: string) => entry !== key) : [...disabled, key],
    );
  };

  return (
    <SettingsSection title="Attachments">
      <FormControlLabel
        control={
          <Switch
            checked={autoPreprocess ?? true}
            onChange={(e) => updateSetting('autoPreprocess', e.target.checked)}
            inputProps={{ 'aria-label': 'Extract text automatically' }}
          />
        }
        label="Extract text automatically"
      />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
        Uses an available MCP tool to read a file the model cannot read itself, before the message is sent.
      </Typography>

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
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 2 }}>
        Sends the file&apos;s path on your disk, so you can ask the model to use a tool on it. The path —
        including your home directory — goes to your configured backend.
      </Typography>

      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
        Detected file handlers
      </Typography>
      {handlers.length === 0 ? (
        <Typography variant="caption" color="text.secondary" data-testid="no-file-handlers">
          None yet. Add an MCP server that can read documents (for example Apache Tika) and it appears here.
        </Typography>
      ) : (
        handlers.map((handler) => {
          const key = handlerKey(handler);
          return (
            <Box
              key={key}
              sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" noWrap>
                  {handler.mimePattern} → {handler.serverName} › {handler.toolName}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  path argument: {handler.pathArg}
                </Typography>
              </Box>
              <Switch
                size="small"
                checked={!disabled.includes(key)}
                onChange={(e) => toggleHandler(handler, e.target.checked)}
                inputProps={{ 'aria-label': `Use ${handler.toolName}` }}
              />
            </Box>
          );
        })
      )}
    </SettingsSection>
  );
};

export default AttachmentsSection;

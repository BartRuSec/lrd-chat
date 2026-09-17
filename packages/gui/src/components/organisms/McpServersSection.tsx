import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Snackbar,
  Typography,
} from '@mui/material';
import type { McpServer, McpServerStatus } from '../../types';
import { useMcpStore } from '../../stores/mcpStore';
import AddMcpDialog from './AddMcpDialog';
import McpServerRow from '../molecules/McpServerRow';
import SettingsSection from '../atoms/SettingsSection';

const DISCONNECTED_FALLBACK = (serverId: string): McpServerStatus => ({ serverId, status: 'disconnected' });

/**
 * MCP server management UI (list + add + edit + enable/disable + delete +
 * retry on error). SQLite is the source of truth; the store loads on mount
 * and settles `connecting` statuses via its bounded status poll. Each row
 * is a `McpServerRow` molecule; the dialog is the `AddMcpDialog` wrapper
 * around the `McpServerForm` organism.
 */
const McpServersSection: React.FC = () => {
  const servers = useMcpStore((s) => s.servers);
  const statuses = useMcpStore((s) => s.statuses);
  const isLoading = useMcpStore((s) => s.isLoading);
  const addError = useMcpStore((s) => s.addError);
  const updateError = useMcpStore((s) => s.updateError);
  const loadServers = useMcpStore((s) => s.loadServers);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const removeServer = useMcpStore((s) => s.removeServer);
  const connectServer = useMcpStore((s) => s.connectServer);
  const clearAddError = useMcpStore((s) => s.clearAddError);
  const clearUpdateError = useMcpStore((s) => s.clearUpdateError);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  return (
    <Box>
      <SettingsSection
        title="MCP Servers"
        action={
          <Button variant="outlined" size="small" onClick={() => setDialogOpen(true)}>
            Add Server
          </Button>
        }
      >
        {isLoading && servers.length === 0 ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
          <CircularProgress size={24} />
        </Box>
      ) : servers.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
          No MCP servers configured
        </Typography>
      ) : (
        servers.map((server) => {
          const status = statuses.get(server.id) ?? DISCONNECTED_FALLBACK(server.id);
          return (
            <McpServerRow
              key={server.id}
              server={server}
              status={status}
              onToggleEnabled={(id, enabled) => void setEnabled(id, enabled)}
              onRetry={(id) => void connectServer(id)}
              onEdit={setEditing}
              onDelete={(id) => void removeServer(id)}
            />
          );
        })
        )}
      </SettingsSection>

      <AddMcpDialog
        open={dialogOpen || editing !== null}
        server={editing}
        onClose={() => {
          setDialogOpen(false);
          setEditing(null);
        }}
      />

      <Snackbar open={addError !== null} autoHideDuration={6000} onClose={() => clearAddError()}>
        <Alert severity="error" onClose={() => clearAddError()} variant="filled">
          {addError}
        </Alert>
      </Snackbar>

      <Snackbar
        open={updateError !== null}
        autoHideDuration={6000}
        onClose={() => clearUpdateError()}
      >
        <Alert severity="error" onClose={() => clearUpdateError()} variant="filled">
          {updateError}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default McpServersSection;

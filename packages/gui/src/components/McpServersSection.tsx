import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  Snackbar,
  Switch,
  Typography,
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import type { McpServerStatus } from '../types';
import { useMcpStore } from '../stores/mcpStore';
import AddMcpDialog from './AddMcpDialog';

/** Status dot colors — gray for anything not yet connected. */
const STATUS_COLORS: Record<string, string> = {
  connected: 'success.main',
  connecting: 'warning.main',
  error: 'error.main',
  disconnected: 'grey.400',
};

const DISCONNECTED_FALLBACK = (serverId: string): McpServerStatus => ({ serverId, status: 'disconnected' });

/**
 * MCP server management UI (list + add + enable/disable + delete).
 * SQLite is the source of truth; the store loads on mount.
 */
const McpServersSection: React.FC = () => {
  const servers = useMcpStore((s) => s.servers);
  const statuses = useMcpStore((s) => s.statuses);
  const isLoading = useMcpStore((s) => s.isLoading);
  const addError = useMcpStore((s) => s.addError);
  const loadServers = useMcpStore((s) => s.loadServers);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const removeServer = useMcpStore((s) => s.removeServer);
  const clearAddError = useMcpStore((s) => s.clearAddError);

  const [dialogOpen, setDialogOpen] = useState(false);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  return (
    <Box>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          mb: 1,
        }}
      >
        <Typography variant="h6">MCP Servers</Typography>
        <Button variant="outlined" size="small" onClick={() => setDialogOpen(true)}>
          Add Server
        </Button>
      </Box>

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
            <Box
              key={server.id}
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                py: 0.5,
              }}
            >
              <Box
                title={status.error ?? status.status}
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  bgcolor: STATUS_COLORS[status.status],
                  flexShrink: 0,
                }}
              />
              <Typography variant="body2" sx={{ flexGrow: 1 }} noWrap>
                {server.name}
              </Typography>
              <Chip label={server.type} size="small" variant="outlined" />
              <Switch
                size="small"
                checked={server.enabled}
                onChange={(e) => void setEnabled(server.id, e.target.checked)}
              />
              <IconButton
                size="small"
                aria-label={`Delete ${server.name}`}
                onClick={() => void removeServer(server.id)}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Box>
          );
        })
      )}

      <AddMcpDialog open={dialogOpen} onClose={() => setDialogOpen(false)} />

      <Snackbar open={addError !== null} autoHideDuration={6000} onClose={() => clearAddError()}>
        <Alert severity="error" onClose={() => clearAddError()} variant="filled">
          {addError}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default McpServersSection;

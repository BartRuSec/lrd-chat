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
  Tooltip,
  Typography,
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { McpServer, McpServerStatus } from '../types';
import { useMcpStore } from '../stores/mcpStore';
import AddMcpDialog from './AddMcpDialog';
import SettingsSection from './SettingsSection';

/** Status dot colors — gray for anything not yet connected. */
const STATUS_COLORS: Record<string, string> = {
  connected: 'success.main',
  connecting: 'warning.main',
  error: 'error.main',
  disconnected: 'grey.400',
};

const DISCONNECTED_FALLBACK = (serverId: string): McpServerStatus => ({ serverId, status: 'disconnected' });

/**
 * MCP server management UI (list + add + edit + enable/disable + delete +
 * retry on error). SQLite is the source of truth; the store loads on mount
 * and settles `connecting` statuses via its bounded status poll.
 */
const McpServersSection: React.FC = () => {
  const servers = useMcpStore((s) => s.servers);
  const statuses = useMcpStore((s) => s.statuses);
  const isLoading = useMcpStore((s) => s.isLoading);
  const addError = useMcpStore((s) => s.addError);
  const updateError = useMcpStore((s) => s.updateError);
  const loadServers = useMcpStore((s) => s.loadServers);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const setAllowAttachments = useMcpStore((s) => s.setAllowAttachments);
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
            <Box
              key={server.id}
              sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1,
                py: 0.5,
              }}
            >
              <Box
                title={status.error ?? status.status}
                data-testid={`mcp-status-dot-${server.id}`}
                data-status={status.status}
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
              {server.env && Object.keys(server.env).length > 0 && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={`env: ${Object.keys(server.env).length}`}
                  data-testid={`mcp-env-badge-${server.id}`}
                />
              )}
              {server.apiKey && (
                <Chip
                  size="small"
                  variant="outlined"
                  label="API key"
                  data-testid={`mcp-apikey-badge-${server.id}`}
                />
              )}
              <Tooltip title="Let this server's tools read attached files">
                <Switch
                  size="small"
                  checked={server.allowAttachments !== false}
                  disabled={!server.enabled}
                  onChange={(e) => void setAllowAttachments(server.id, e.target.checked)}
                  inputProps={{ 'aria-label': `Attachments for ${server.name}` }}
                />
              </Tooltip>
              <Switch
                size="small"
                checked={server.enabled}
                onChange={(e) => void setEnabled(server.id, e.target.checked)}
                inputProps={{ 'aria-label': `Enable ${server.name}` }}
              />
              {status.status === 'error' && (
                <IconButton
                  size="small"
                  aria-label={`Retry ${server.name}`}
                  onClick={() => void connectServer(server.id)}
                >
                  <RefreshIcon fontSize="small" />
                </IconButton>
              )}
              <IconButton
                size="small"
                aria-label={`Edit ${server.name}`}
                onClick={() => setEditing(server)}
              >
                <EditIcon fontSize="small" />
              </IconButton>
              <IconButton
                size="small"
                aria-label={`Delete ${server.name}`}
                onClick={() => void removeServer(server.id)}
              >
                <DeleteIcon fontSize="small" />
              </IconButton>
              {status.status === 'error' && status.error && (
                <Typography
                  variant="caption"
                  color="error"
                  noWrap
                  title={status.error}
                  data-testid="mcp-error-caption"
                  sx={{ flexBasis: '100%', pl: 3.5 }}
                >
                  {status.error}
                </Typography>
              )}
            </Box>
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

import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import type { McpServer, McpServerStatus } from '../../types';
import { useMcpStore } from '../../stores/mcpStore';
import { serializeAllServersJson } from '@lrdchat/mcpConfigJson';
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
  const loadServers = useMcpStore((s) => s.loadServers);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const removeServer = useMcpStore((s) => s.removeServer);
  const connectServer = useMcpStore((s) => s.connectServer);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServer | null>(null);

  useEffect(() => {
    void loadServers();
  }, [loadServers]);

  const handleExport = async (): Promise<void> => {
    const json = serializeAllServersJson(servers);
    await window.electron?.saveTextFile?.(json, 'mcp-servers.json');
  };

  return (
    <Box>
      <SettingsSection
        title="MCP Servers"
        action={
          <Stack direction="row" spacing={1} alignItems="center">
            <Tooltip title="Export all servers as JSON (includes API keys — keep the file secure)">
              <span>
                <IconButton
                  size="small"
                  aria-label="Export MCP servers"
                  disabled={servers.length === 0}
                  onClick={() => void handleExport()}
                >
                  <DownloadIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Button variant="outlined" size="small" onClick={() => setDialogOpen(true)}>
              Add Server
            </Button>
          </Stack>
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

    </Box>
  );
};

export default McpServersSection;

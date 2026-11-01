import React, { useState } from 'react';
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
import UploadFileIcon from '@mui/icons-material/UploadFile';
import type { McpServerView, McpServerStatus } from '../../types';
import { useMcp } from '../../hooks/useMcp';
import { useUiStore } from '../../stores/uiStore';
import AddMcpDialog from './AddMcpDialog';
import McpServerRow from '../molecules/McpServerRow';
import SettingsSection from '../atoms/SettingsSection';
import { eventsChannel } from '../../utils/eventsChannel';

const DISCONNECTED_FALLBACK = (serverId: string): McpServerStatus => ({ serverId, status: 'disconnected' });

/**
 * MCP server management UI (list + add + edit + enable/disable + delete +
 * retry on error + export/import as JSON). The main process is the source of
 * truth; the `useMcp` state loads on mount and re-reads on the
 * `data:changed` broadcast (including background status transitions —
 * no settle-poll). Each row is a `McpServerRow` molecule; the dialog is the
 * `AddMcpDialog` wrapper around the `McpServerForm` organism.
 */
const McpServersSection: React.FC = () => {
  const { servers, statuses, isLoading, setEnabled, connectServer, acceptCert, rejectCert, trustCert, removeServer, importServers } = useMcp();
  const showToast = useUiStore((s) => s.showToast);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<McpServerView | null>(null);

  const handleExport = async (): Promise<void> => {
    const json = await eventsChannel().mcpExport();
    await eventsChannel().saveTextFile(json, 'mcp-servers.json');
  };

  const handleImport = async (): Promise<void> => {
    const picked = await eventsChannel().openTextFile();
    if (!picked) return;
    try {
      await importServers(picked.contents);
    } catch (error) {
      showToast({ severity: 'error', message: error instanceof Error ? error.message : 'Failed to import MCP servers' });
    }
  };

  return (
    <Box>
      <SettingsSection
        title="MCP Servers"
        action={
          <Stack direction="row" spacing={1} alignItems="center">
            <Tooltip title="Import servers from an exported JSON (includes API keys — keep the file secure)">
              <span>
                <IconButton
                  size="small"
                  aria-label="Import MCP servers"
                  onClick={() => void handleImport()}
                >
                  <UploadFileIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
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
          const status = statuses?.get(server.id) ?? DISCONNECTED_FALLBACK(server.id);
          return (
            <McpServerRow
              key={server.id}
              server={server}
              status={status}
              onToggleEnabled={(id, enabled) => void setEnabled(id, enabled)}
              onRetry={(id) => void connectServer(id)}
              onAcceptCert={(id, fingerprint) => void acceptCert(id, fingerprint)}
              onRejectCert={(id) => void rejectCert(id)}
              onTrustCert={(id) => void trustCert(id)}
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

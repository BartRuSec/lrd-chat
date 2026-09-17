import React from 'react';
import { Box, Chip, IconButton, Switch, Tooltip, Typography } from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { McpServer, McpServerStatus } from '../../types';

/** Status dot colors — gray for anything not yet connected. */
const STATUS_COLORS: Record<string, string> = {
  connected: 'success.main',
  connecting: 'warning.main',
  error: 'error.main',
  disconnected: 'grey.400',
};

interface McpServerRowProps {
  server: McpServer;
  status: McpServerStatus;
  onToggleEnabled: (id: string, enabled: boolean) => void;
  onRetry: (id: string) => void;
  onEdit: (server: McpServer) => void;
  onDelete: (id: string) => void;
}

/**
 * One MCP server row: status dot, name, type/credential badges, enable
 * switch, retry (on error), edit, delete and the error caption.
 */
const McpServerRow: React.FC<McpServerRowProps> = ({
  server,
  status,
  onToggleEnabled,
  onRetry,
  onEdit,
  onDelete,
}) => (
  <Box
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
    {server.allowAttachments === false && (
      <Tooltip title="This server is not used to read attachments">
        <Chip
          size="small"
          variant="outlined"
          label="no files"
          data-testid={`mcp-nofiles-badge-${server.id}`}
        />
      </Tooltip>
    )}
    <Switch
      size="small"
      checked={server.enabled}
      onChange={(e) => onToggleEnabled(server.id, e.target.checked)}
      inputProps={{ 'aria-label': `Enable ${server.name}` }}
    />
    {status.status === 'error' && (
      <IconButton
        size="small"
        aria-label={`Retry ${server.name}`}
        onClick={() => onRetry(server.id)}
      >
        <RefreshIcon fontSize="small" />
      </IconButton>
    )}
    <IconButton
      size="small"
      aria-label={`Edit ${server.name}`}
      onClick={() => onEdit(server)}
    >
      <EditIcon fontSize="small" />
    </IconButton>
    <IconButton
      size="small"
      aria-label={`Delete ${server.name}`}
      onClick={() => onDelete(server.id)}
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

export default McpServerRow;

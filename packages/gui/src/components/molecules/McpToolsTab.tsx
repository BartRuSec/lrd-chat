import React from 'react';
import { Alert, Box, Button, CircularProgress, Switch, Typography } from '@mui/material';
import type { McpServerStatus } from '../../types';

interface McpToolsTabProps {
  /** Live connection status of the server, or `undefined` while statuses are still loading. */
  status: McpServerStatus | undefined;
  /** Names of the tools the user switched off. */
  disabledTools: string[];
  onToggleTool: (name: string, enabled: boolean) => void;
  /** Re-attempts the connection (and so the tool listing). */
  onRetry: () => void;
}

/**
 * The "Tools" tab of the MCP server dialog: lists the tools the server
 * exposes with a switch each (on = available to the model), or the
 * connection error when the listing could not be fetched. While the server
 * is not connected the stored disabled list is left untouched.
 */
const McpToolsTab: React.FC<McpToolsTabProps> = ({ status, disabledTools, onToggleTool, onRetry }) => {
  if (!status || status.status === 'connecting') {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }} data-testid="mcp-tools-loading">
        <CircularProgress size={16} />
        <Typography variant="body2">Loading tools…</Typography>
      </Box>
    );
  }

  if (status.status !== 'connected') {
    const message =
      status.status === 'error'
        ? (status.error ?? 'Could not connect to the MCP server.')
        : 'The server is not connected, so its tools cannot be listed.';
    return (
      <Alert
        severity={status.status === 'error' ? 'error' : 'info'}
        data-testid="mcp-tools-error"
        action={
          <Button color="inherit" size="small" onClick={onRetry}>
            Retry
          </Button>
        }
      >
        {message}
      </Alert>
    );
  }

  const tools = status.tools ?? [];
  if (tools.length === 0) {
    return <Typography variant="body2">This server exposes no tools.</Typography>;
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      {tools.map((tool) => (
        <Box key={tool.name} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
              {tool.name}
            </Typography>
            {tool.description && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {tool.description}
              </Typography>
            )}
          </Box>
          <Switch
            checked={!disabledTools.includes(tool.name)}
            onChange={(e) => onToggleTool(tool.name, e.target.checked)}
            inputProps={{ 'aria-label': `Enable tool ${tool.name}` }}
          />
        </Box>
      ))}
    </Box>
  );
};

export default McpToolsTab;

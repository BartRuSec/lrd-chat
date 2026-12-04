import React, { useState } from 'react';
import { Alert, Box, Button, CircularProgress, Switch, TextField, Tooltip, Typography } from '@mui/material';
import type { McpServerStatus } from '../../types';

interface McpToolsTabProps {
  /** Result of listing the server's tools, or `undefined` while the listing is loading. */
  status: McpServerStatus | undefined;
  /** Names of the tools the user switched off. */
  disabledTools: string[];
  onToggleTool: (name: string, enabled: boolean) => void;
  /** Re-attempts the listing. */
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
    <ToolList tools={tools} disabledTools={disabledTools} onToggleTool={onToggleTool} />
  );
};

interface ToolListProps {
  tools: NonNullable<McpServerStatus['tools']>;
  disabledTools: string[];
  onToggleTool: (name: string, enabled: boolean) => void;
}

/** Searchable, compact list: one line per tool, full description on hover or on expand. */
const ToolList: React.FC<ToolListProps> = ({ tools, disabledTools, onToggleTool }) => {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const needle = query.trim().toLowerCase();
  const filtered = needle ? tools.filter((t) => t.name.toLowerCase().includes(needle)) : tools;
  const enabledCount = tools.filter((t) => !disabledTools.includes(t.name)).length;

  const toggleExpanded = (name: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  const setAll = (enabled: boolean) => {
    for (const tool of filtered) {
      if (disabledTools.includes(tool.name) === enabled) onToggleTool(tool.name, enabled);
    }
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <TextField
          size="small"
          placeholder="Search tools"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          inputProps={{ 'aria-label': 'Search tools' }}
          sx={{ flex: 1, minWidth: 160 }}
        />
        <Button size="small" onClick={() => setAll(true)} disabled={filtered.length === 0}>
          Enable all
        </Button>
        <Button size="small" onClick={() => setAll(false)} disabled={filtered.length === 0}>
          Disable all
        </Button>
      </Box>
      <Typography variant="caption" color="text.secondary" data-testid="mcp-tools-count">
        {enabledCount} of {tools.length} enabled
      </Typography>

      <Box sx={{ maxHeight: 360, overflowY: 'auto', scrollbarGutter: 'stable', pr: 1 }}>
        {filtered.length === 0 && <Typography variant="body2">No tools match “{query}”.</Typography>}
        {filtered.map((tool) => {
          const isOpen = expanded.has(tool.name);
          return (
            <Box key={tool.name} sx={{ borderBottom: 1, borderColor: 'divider' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 36 }}>
                <Tooltip title={tool.description ?? ''} placement="top-start" enterDelay={500}>
                  <Box
                    role="button"
                    tabIndex={0}
                    aria-expanded={isOpen}
                    onClick={() => toggleExpanded(tool.name)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleExpanded(tool.name);
                      }
                    }}
                    sx={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 1, cursor: 'pointer' }}
                  >
                    <Typography variant="body2" noWrap sx={{ fontFamily: 'monospace', flexShrink: 0, maxWidth: '55%' }}>
                      {tool.name}
                    </Typography>
                    {!isOpen && tool.description && (
                      <Typography variant="caption" color="text.secondary" noWrap sx={{ minWidth: 0 }}>
                        {tool.description}
                      </Typography>
                    )}
                  </Box>
                </Tooltip>
                <Switch
                  size="small"
                  checked={!disabledTools.includes(tool.name)}
                  onChange={(e) => onToggleTool(tool.name, e.target.checked)}
                  inputProps={{ 'aria-label': `Enable tool ${tool.name}` }}
                />
              </Box>
              {isOpen && tool.description && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pb: 1, whiteSpace: 'pre-wrap' }}>
                  {tool.description}
                </Typography>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};

export default McpToolsTab;

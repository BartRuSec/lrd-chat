import React, { useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, IconButton, Switch, Tooltip, Typography } from '@mui/material';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { McpServerView, McpServerStatus } from '../../types';

/** Status dot colors — gray for anything not yet connected. */
const STATUS_COLORS: Record<string, string> = {
  connected: 'success.main',
  connecting: 'warning.main',
  error: 'error.main',
  disconnected: 'grey.400',
};

interface McpServerRowProps {
  server: McpServerView;
  status: McpServerStatus;
  onToggleEnabled: (id: string, enabled: boolean) => void;
  onRetry: (id: string) => void;
  onEdit: (server: McpServerView) => void;
  onDelete: (id: string) => void;
  /** Accept the new key a pinned server presented (the key shown in the warning). */
  onAcceptCert?: (id: string, fingerprint: string) => void;
  onRejectCert?: (id: string) => void;
  /** Switch an untrusted-certificate server to pinned trust. */
  onTrustCert?: (id: string) => void;
}

const ELLIPSIS = '\u2026';

/**
 * Server name that truncates to a width-measured `<start>…` when it overflows
 * its container, with a tooltip showing the full name while truncated.
 */
const MeasuredName: React.FC<{ name: string; id: string }> = ({ name, id }) => {
  const containerRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(name);

  useEffect(() => {
    const containerEl = containerRef.current;
    const measureEl = measureRef.current;
    if (!containerEl || !measureEl) return;

    if (typeof ResizeObserver === 'undefined') return;

    const update = (): void => {
      const max = containerEl.clientWidth;
      if (name === '' || max <= 0) {
        measureEl.textContent = '';
        setTruncated(name);
        return;
      }
      let lo = 0;
      let hi = name.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        measureEl.textContent = name.slice(0, mid);
        if (measureEl.scrollWidth <= max) lo = mid;
        else hi = mid - 1;
      }
      // The probe span is only a width-measurement scratchpad: clear it so the
      // name does not exist twice in the DOM (tests + screen readers see one).
      measureEl.textContent = '';
      if (lo === name.length) setTruncated(name);
      else {
        const head = name.slice(0, lo).replace(/[\s.,:;!?]+$/, '');
        setTruncated(head + ELLIPSIS);
      }
    };

    const ro = new ResizeObserver(update);
    ro.observe(containerEl);
    return () => ro.disconnect();
  }, [name]);

  return (
    <Tooltip title={truncated === name ? undefined : name} placement="top-start">
      <Typography
        ref={containerRef}
        variant="body2"
        data-testid={`mcp-name-${id}`}
        sx={{ flex: '1 1 0', minWidth: 0, overflow: 'hidden' }}
        noWrap
      >
        {truncated || name}
        <span
          ref={measureRef}
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: -9999,
            top: 0,
            visibility: 'hidden',
            whiteSpace: 'nowrap',
          }}
        />
      </Typography>
    </Tooltip>
  );
};

/**
 * One MCP server row: status dot, name, type badge, enable
 * switch, retry (on error), edit, delete and the error caption.
 */
const McpServerRow: React.FC<McpServerRowProps> = ({
  server,
  status,
  onToggleEnabled,
  onRetry,
  onEdit,
  onDelete,
  onAcceptCert,
  onRejectCert,
  onTrustCert,
}) => {
  const { certChange } = status;
  return (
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
    <MeasuredName key={server.name} name={server.name} id={server.id} />
    
    
    {server.allowAttachments === false && (
      <Tooltip title="This server is not used to read attachments">
        <IconButton
          size="small"
          aria-label={`Attachments: ${server.name}`}
          data-testid={`mcp-nofiles-badge-${server.id}`}
          sx={{ p: 0.5 }}
        >
          <span style={{ position: 'relative', display: 'inline-flex' }}>
            <AttachFileIcon fontSize="small" sx={{ color: 'text.secondary' }} />
            <Box
              component="span"
              sx={{
                position: 'absolute',
                top: '50%',
                left: '-6%',
                right: '-6%',
                height: 2,
                bgcolor: 'error.main',
                transform: 'translateY(-50%) rotate(-35deg)',
                pointerEvents: 'none',
              }}
            />
          </span>
        </IconButton>
      </Tooltip>
    )}
    <Chip label={server.type} size="small" variant="outlined" />
    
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
    {certChange && (
      <Box data-testid="mcp-cert-change" sx={{ flexBasis: '100%', pl: 3.5, display: 'flex', flexDirection: 'column', gap: 0.5 }}>
        <Typography variant="caption" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>
          Pinned: {certChange.pinned}
          <br />
          Presented: {certChange.presented}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button
            size="small"
            variant="outlined"
            color="warning"
            onClick={() => onAcceptCert?.(server.id, certChange.presented)}
          >
            Accept new certificate
          </Button>
          <Button size="small" onClick={() => onRejectCert?.(server.id)}>
            Reject (disable server)
          </Button>
        </Box>
      </Box>
    )}
    {status.tlsUntrusted && (
      <Box sx={{ flexBasis: '100%', pl: 3.5 }}>
        <Button size="small" variant="outlined" onClick={() => onTrustCert?.(server.id)}>
          Trust and pin this certificate
        </Button>
      </Box>
    )}
  </Box>
  );
};

export default McpServerRow;

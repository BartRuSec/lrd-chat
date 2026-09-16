import React, { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  FormControlLabel,
  Switch,
  Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import type { McpServer, McpTransportType, NewMcpServerInput } from '../types';
import { useMcpStore } from '../stores/mcpStore';
import { validateMcpServerInput } from '../utils/mcpValidation';

interface AddMcpDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * `null`/absent → add mode; a server record → edit mode (fields prefilled
   * from the record; Save persists via `mcpUpdate` and re-connects).
   */
  server?: McpServer | null;
}

/** The stdio command line for a server (command + explicit args). */
const commandFor = (server: McpServer | null): string =>
  server ? [server.command ?? '', ...(server.args ?? [])].join(' ').trim() : '';

interface McpServerFormProps {
  onClose: () => void;
  server: McpServer | null;
}

/**
 * The actual dialog content + actions. Field state is initialized from the
 * `server` prop (add mode → empty defaults; edit mode → the server's values)
 * and the parent remounts this component via `key` whenever the dialog
 * opens for a different server — so there is no effect-based prefill (and no
 * cascading-rendering setState-in-effect).
 */
const McpServerForm: React.FC<McpServerFormProps> = ({ onClose, server }) => {
  const addServer = useMcpStore((s) => s.addServer);
  const updateServer = useMcpStore((s) => s.updateServer);
  const servers = useMcpStore((s) => s.servers);

  const [name, setName] = useState(server?.name ?? '');
  const [type, setType] = useState<McpTransportType>(server?.type ?? 'stdio');
  const [command, setCommand] = useState(commandFor(server));
  const [url, setUrl] = useState(server?.url ?? '');
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>(
    server?.env ? Object.entries(server.env).map(([key, value]) => ({ key, value })) : [],
  );
  const [apiKey, setApiKey] = useState(server?.apiKey ?? '');
  const [allowAttachments, setAllowAttachments] = useState(server?.allowAttachments !== false);
  const [errors, setErrors] = useState<{ name?: string; command?: string; url?: string; env?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  /** Reset to the current mode's defaults (edit mode → the server's values). */
  const resetForm = () => {
    setName(server?.name ?? '');
    setType(server?.type ?? 'stdio');
    setCommand(commandFor(server));
    setUrl(server?.url ?? '');
    setEnvRows(server?.env ? Object.entries(server.env).map(([key, value]) => ({ key, value })) : []);
    setApiKey(server?.apiKey ?? '');
    setAllowAttachments(server?.allowAttachments !== false);
    setErrors({});
  };

  const updateEnvRow = (index: number, field: 'key' | 'value', value: string) => {
    setEnvRows((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };

  const removeEnvRow = (index: number) => {
    setEnvRows((rows) => rows.filter((_, i) => i !== index));
  };

  const handleClose = () => {
    if (submitting) return;
    resetForm();
    onClose();
  };

  const handleSubmit = async () => {
    // The row switch is the source of truth for `enabled` — re-read it from
    // the live store row (not the `server` prop snapshot) so a background
    // refresh between opening the dialog and saving cannot be clobbered.
    const fresh = server ? servers.find((s) => s.id === server.id) : undefined;
    // Env rows: keys are required (trimmed), values optional; rows with an
    // empty key are silently dropped. Duplicate keys are a dialog-level
    // error (the rows are validated here, not in the built record).
    const filledRows = envRows
      .map((row) => ({ key: row.key.trim(), value: row.value }))
      .filter((row) => row.key.length > 0);
    let envError: string | undefined;
    const seenKeys = new Set<string>();
    for (const row of filledRows) {
      if (seenKeys.has(row.key)) {
        envError = 'Duplicate environment variable name';
        break;
      }
      seenKeys.add(row.key);
    }
    const input: NewMcpServerInput = {
      name: name.trim(),
      type,
      command: type === 'stdio' ? command.trim() : undefined,
      url: type === 'http' ? url.trim() : undefined,
      enabled: server ? (fresh?.enabled ?? server.enabled) : true,
      // The dialog has no headers field — preserve the existing http headers
      // so saving an edit cannot wipe them.
      headers: server && type === 'http' ? (fresh?.headers ?? server.headers) : undefined,
      // Per-server credentials: env for stdio only, apiKey for http only —
      // a type switch clears the other transport's field.
      env:
        type === 'stdio' && filledRows.length > 0
          ? Object.fromEntries(filledRows.map((row) => [row.key, row.value]))
          : undefined,
      apiKey: type === 'http' ? apiKey.trim() || undefined : undefined,
      allowAttachments,
    };
    const result = validateMcpServerInput(input);
    if (!result.valid || envError) {
      setErrors({ ...result.errors, ...(envError ? { env: envError } : {}) });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      if (server) {
        await updateServer(server.id, input);
        // updateServer surfaces failures as the store's `updateError`
        // (snackbar) — keep the dialog open so the form can be fixed.
        if (useMcpStore.getState().updateError !== null) return;
      } else {
        await addServer(input);
      }
      resetForm();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>{server ? 'Edit MCP Server' : 'Add MCP Server'}</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
          <FormControl>
            <InputLabel id="mcp-type-label">Transport</InputLabel>
            <Select
              labelId="mcp-type-label"
              label="Transport"
              value={type}
              onChange={(e) => setType(e.target.value as McpTransportType)}
            >
              <MenuItem value="stdio">stdio (command)</MenuItem>
              <MenuItem value="http">http(s)</MenuItem>
            </Select>
          </FormControl>

          <TextField
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={Boolean(errors.name)}
            helperText={errors.name}
            placeholder="My MCP Server"
          />

          {type === 'stdio' ? (
            <TextField
              label="Command"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              error={Boolean(errors.command)}
              helperText={errors.command}
              placeholder="node /path/to/server.js --flag value"
            />
          ) : (
            <TextField
              label="URL"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              error={Boolean(errors.url)}
              helperText={errors.url}
              placeholder="https://mcp.example.com/sse"
            />
          )}

          {type === 'stdio' && (
            <Box
              sx={{
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                p: 1.5,
              }}
            >
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                Environment variables
              </Typography>
              {envRows.map((row, i) => (
                <Box key={i} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 1 }}>
                  <TextField
                    size="small"
                    value={row.key}
                    onChange={(e) => updateEnvRow(i, 'key', e.target.value)}
                    placeholder="NAME"
                    inputProps={{ 'aria-label': `Env ${i + 1} key` }}
                  />
                  <TextField
                    size="small"
                    sx={{ flexGrow: 1 }}
                    value={row.value}
                    onChange={(e) => updateEnvRow(i, 'value', e.target.value)}
                    placeholder="value"
                    inputProps={{ 'aria-label': `Env ${i + 1} value` }}
                  />
                  <IconButton size="small" aria-label={`Remove env ${i + 1}`} onClick={() => removeEnvRow(i)}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </Box>
              ))}
              <Button
                size="small"
                startIcon={<AddIcon />}
                onClick={() => setEnvRows((rows) => [...rows, { key: '', value: '' }])}
              >
                Add variable
              </Button>
              {errors.env && (
                <Typography variant="body2" color="error" data-testid="mcp-env-error">
                  {errors.env}
                </Typography>
              )}
            </Box>
          )}

          {type === 'http' && (
            <TextField
              label="API key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              helperText="Sent as Authorization: Bearer <key> on every request."
            />
          )}

          <FormControlLabel
            control={
              <Switch
                checked={allowAttachments}
                onChange={(e) => setAllowAttachments(e.target.checked)}
                inputProps={{ 'aria-label': 'Use for attachments' }}
              />
            }
            label="Use for attachments"
          />
          <Typography variant="caption" color="text.secondary" sx={{ mt: -1 }}>
            Let this server&apos;s tools read files you attach. Turn it off for a server whose tools
            are not about documents — it stays connected and available to the model.
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={handleClose} disabled={submitting}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void handleSubmit()} disabled={submitting}>
          {server ? 'Save' : 'Add'}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

/**
 * Add/edit MCP server form (stdio command line or http URL). One dialog,
 * two modes. Validation is client-side (pure util); the IPC handler remains
 * the authoritative owner. `server == null` → add mode; otherwise edit mode.
 * The `server` prop is only the click-time prefill snapshot — on save,
 * `enabled`/`headers` are re-read from the live store row.
 */
const AddMcpDialog: React.FC<AddMcpDialogProps> = ({ open, onClose, server = null }) => {
  if (!open) return null;
  // Keyed remount: reopening for a different server (or add ↔ edit) resets
  // the form to that mode's defaults without an effect.
  return <McpServerForm key={server?.id ?? 'add'} onClose={onClose} server={server} />;
};

export default AddMcpDialog;

import React, { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  TextField,
} from '@mui/material';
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
  const [errors, setErrors] = useState<{ name?: string; command?: string; url?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  /** Reset to the current mode's defaults (edit mode → the server's values). */
  const resetForm = () => {
    setName(server?.name ?? '');
    setType(server?.type ?? 'stdio');
    setCommand(commandFor(server));
    setUrl(server?.url ?? '');
    setErrors({});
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
    const input: NewMcpServerInput = {
      name: name.trim(),
      type,
      command: type === 'stdio' ? command.trim() : undefined,
      url: type === 'http' ? url.trim() : undefined,
      enabled: server ? (fresh?.enabled ?? server.enabled) : true,
      // The dialog has no headers field — preserve the existing http headers
      // so saving an edit cannot wipe them.
      headers: server && type === 'http' ? (fresh?.headers ?? server.headers) : undefined,
    };
    const result = validateMcpServerInput(input);
    if (!result.valid) {
      setErrors(result.errors);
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

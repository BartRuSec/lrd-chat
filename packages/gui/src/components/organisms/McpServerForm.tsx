import React, { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  FormControlLabel,
  Switch,
  Typography,
} from '@mui/material';
import type { McpServer, McpTransportType, NewMcpServerInput } from '../../types';
import { useMcpStore } from '../../stores/mcpStore';
import { validateMcpServerInput } from '../../utils/mcpValidation';
import EnvVarRows from '../molecules/EnvVarRows';
import McpConnectionFields from '../molecules/McpConnectionFields';

/** The stdio command line for a server (command + explicit args). */
const commandFor = (server: McpServer | null): string =>
  server ? [server.command ?? '', ...(server.args ?? [])].join(' ').trim() : '';

interface McpServerFormProps {
  onClose: () => void;
  server: McpServer | null;
}

/**
 * The MCP server dialog form body (stdio command line or http URL). Field
 * state is initialized from the `server` prop (add mode → empty defaults;
 * edit mode → the server's values) and the parent remounts this component
 * via `key` whenever the dialog opens for a different server — so there is
 * no effect-based prefill (and no cascading-rendering setState-in-effect).
 * On save, `enabled`/`headers` are re-read from the live store row (the
 * `server` prop is only the click-time prefill snapshot).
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
  // Per-server per-turn tool-call limit (0 = unlimited). String state; an
  // absent server value (add mode, or a pre-v8 row) prefills the default 8.
  const [maxToolCalls, setMaxToolCalls] = useState(String(server?.maxToolCalls ?? 8));
  const [errors, setErrors] = useState<{ name?: string; command?: string; url?: string; env?: string; maxToolCalls?: string }>({});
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
    setMaxToolCalls(String(server?.maxToolCalls ?? 8));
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
    // Tool-call limit: 0 and arbitrarily large integers are valid (no upper
    // bound). An EMPTY field is not an error — it falls back to the prefilled
    // default (the server's value in edit mode, 8 in add mode); only a
    // non-empty value that is not a non-negative integer raises the error.
    const trimmedLimit = maxToolCalls.trim();
    let limitValue: number | undefined;
    let limitError: string | undefined;
    if (trimmedLimit === '') {
      limitValue = server?.maxToolCalls ?? 8;
    } else if (/^\d+$/.test(trimmedLimit)) {
      limitValue = parseInt(trimmedLimit, 10);
    } else {
      limitError = 'Tool call limit must be 0 (unlimited) or a positive integer';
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
      maxToolCalls: limitValue,
    };
    const result = validateMcpServerInput(input);
    if (!result.valid || envError || limitError) {
      setErrors({
        ...result.errors,
        ...(envError ? { env: envError } : {}),
        ...(limitError ? { maxToolCalls: limitError } : {}),
      });
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      // A failed write raises its own toast; keep the dialog open so the
      // form can be fixed rather than losing what the user typed.
      const saved = server ? await updateServer(server.id, input) : await addServer(input);
      if (!saved) return;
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
          <McpConnectionFields
            type={type}
            onTypeChange={setType}
            name={name}
            onNameChange={setName}
            command={command}
            onCommandChange={setCommand}
            url={url}
            onUrlChange={setUrl}
            errors={errors}
          />

          {type === 'stdio' && (
            <EnvVarRows
              rows={envRows}
              error={errors.env}
              onUpdateRow={updateEnvRow}
              onRemoveRow={removeEnvRow}
              onAddRow={() => setEnvRows((rows) => [...rows, { key: '', value: '' }])}
            />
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

          <TextField
            label="Tool call limit"
            value={maxToolCalls}
            onChange={(e) => setMaxToolCalls(e.target.value)}
            inputProps={{ inputMode: 'numeric' }}
            error={Boolean(errors.maxToolCalls)}
            helperText={
              errors.maxToolCalls ??
              'Max tool calls this server may run per chat turn. 0 = unlimited. Default 8.'
            }
          />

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
            Let this server's tools read files you attach. Turn it off for a server whose tools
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

export default McpServerForm;

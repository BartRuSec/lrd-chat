import React, { useState } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  MenuItem,
  FormControlLabel,
  Switch,
  Tab,
  Tabs,
  Typography,
} from '@mui/material';
import type { McpServerStatus, McpServerView, McpTlsTrust, McpTransportType, NewMcpServerInput } from '../../types';
import { useMcp } from '../../hooks/useMcp';
import { validateMcpServerInput } from '@lrd-chat/shared/mcpValidation';
import ApiKeyField from '../molecules/ApiKeyField';
import KeyValueRows from '../molecules/KeyValueRows';
import McpConnectionFields from '../molecules/McpConnectionFields';
import McpJsonEditor from '../molecules/McpJsonEditor';
import McpToolsTab from '../molecules/McpToolsTab';
import { parseCommandLine, formatCommandLine } from '@lrd-chat/shared/commandLine';
import { parseMcpServerConfigJson, serializeSingleServerJson, type ParsedMcpServerConfig } from '@lrd-chat/shared/mcpConfigJson';

/** The stdio command line for a server (command + explicit args). */
const commandFor = (server: McpServerView | null): string =>
  server ? [server.command ?? '', ...(server.args ?? [])].join(' ').trim() : '';

/** Builds a `{key, value}` row list from a record, for KeyValueRows prefill. */
const rowsFromRecord = (record: Record<string, string> | undefined): Array<{ key: string; value: string }> =>
  record ? Object.entries(record).map(([key, value]) => ({ key, value })) : [];

interface McpServerFormProps {
  onClose: () => void;
  server: McpServerView | null;
}

type FormMode = 'visual' | 'json' | 'tools';

/**
 * The MCP server dialog form body (stdio command line or http URL). Field
 * state is initialized from the `server` prop (add mode → empty defaults;
 * edit mode → the server's values) and the parent remounts this component
 * via `key` whenever the dialog opens for a different server — so there is
 * no effect-based prefill (and no cascading-rendering setState-in-effect).
 * On save, `enabled` is re-read from the live store row (the `server` prop
 * is only the click-time prefill snapshot).
 *
 * Visual and "Edit (JSON)" are two views of the same connection body — the
 * Name field is the only thing that stays visible in both (so there's no
 * Name-vs-JSON-key ambiguity). Switching Visual→JSON always succeeds (it's
 * just formatting); switching JSON→Visual is blocked with an inline error
 * whenever the JSON doesn't parse into a valid config — you can never land
 * on a Visual view of broken JSON.
 */
const McpServerForm: React.FC<McpServerFormProps> = ({ onClose, server }) => {
  const { servers, addServer, updateServer, listTools } = useMcp();

  const [mode, setMode] = useState<FormMode>('visual');
  const [jsonText, setJsonText] = useState('');
  const [jsonError, setJsonError] = useState<string | undefined>();
  // Result of the Tools tab's listing; `undefined` while it loads.
  const [toolsStatus, setToolsStatus] = useState<McpServerStatus | undefined>();

  const [name, setName] = useState(server?.name ?? '');
  const [type, setType] = useState<McpTransportType>(server?.type ?? 'stdio');
  const [command, setCommand] = useState(commandFor(server));
  const [url, setUrl] = useState(server?.url ?? '');
  const [envRows, setEnvRows] = useState<Array<{ key: string; value: string }>>(rowsFromRecord(server?.env));
  const [headerRows, setHeaderRows] = useState<Array<{ key: string; value: string }>>(rowsFromRecord(server?.headers));
  const [apiKey, setApiKey] = useState(server?.apiKey ?? '');
  const [apiKeyExpression, setApiKeyExpression] = useState(server?.apiKeyExpression ?? '');
  const [allowAttachments, setAllowAttachments] = useState(server?.allowAttachments !== false);
  // Per-server per-turn tool-call limit (0 = unlimited). String state; an
  // absent server value (add mode, or a pre-v8 row) prefills the default 8.
  const [maxToolCalls, setMaxToolCalls] = useState(String(server?.maxToolCalls ?? 8));
  // Connection timeout override, ms. Empty = unset (falls back to the global default).
  const [timeoutInput, setTimeoutInput] = useState(server?.timeout !== undefined ? String(server.timeout) : '');
  const [tlsTrust, setTlsTrust] = useState<McpTlsTrust>(server?.tlsTrust ?? 'system');
  // The stored pin is shown read-only and sent back on save; "Reset pin" blanks it (re-learned on the next connect).
  const [pinnedKey, setPinnedKey] = useState<string | undefined>(server?.pinnedKeySha256);
  // Tools the user switched off — only these are persisted (absent = all enabled).
  const [disabledTools, setDisabledTools] = useState<string[]>(server?.disabledTools ?? []);
  const [errors, setErrors] = useState<{
    name?: string;
    command?: string;
    url?: string;
    env?: string;
    headers?: string;
    maxToolCalls?: string;
    timeout?: string;
    apiKeyExpression?: string;
  }>({});
  const [submitting, setSubmitting] = useState(false);

  /** Reset to the current mode's defaults (edit mode → the server's values). */
  const resetForm = () => {
    setMode('visual');
    setJsonText('');
    setJsonError(undefined);
    setName(server?.name ?? '');
    setType(server?.type ?? 'stdio');
    setCommand(commandFor(server));
    setUrl(server?.url ?? '');
    setEnvRows(rowsFromRecord(server?.env));
    setHeaderRows(rowsFromRecord(server?.headers));
    setApiKey(server?.apiKey ?? '');
    setApiKeyExpression(server?.apiKeyExpression ?? '');
    setAllowAttachments(server?.allowAttachments !== false);
    setMaxToolCalls(String(server?.maxToolCalls ?? 8));
    setTimeoutInput(server?.timeout !== undefined ? String(server.timeout) : '');
    setTlsTrust(server?.tlsTrust ?? 'system');
    setPinnedKey(server?.pinnedKeySha256);
    setDisabledTools(server?.disabledTools ?? []);
    setErrors({});
  };

  const updateEnvRow = (index: number, field: 'key' | 'value', value: string) => {
    setEnvRows((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };
  const removeEnvRow = (index: number) => {
    setEnvRows((rows) => rows.filter((_, i) => i !== index));
  };

  const updateHeaderRow = (index: number, field: 'key' | 'value', value: string) => {
    setHeaderRows((rows) => rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };
  const removeHeaderRow = (index: number) => {
    setHeaderRows((rows) => rows.filter((_, i) => i !== index));
  };

  /** Serializes the current Visual-mode fields into a JSON-ready config (used by the Visual→JSON toggle). */
  const buildParsedFromVisual = (): ParsedMcpServerConfig => {
    const filledEnv = Object.fromEntries(
      envRows.map((r) => ({ key: r.key.trim(), value: r.value })).filter((r) => r.key.length > 0).map((r) => [r.key, r.value]),
    );
    const filledHeaders = Object.fromEntries(
      headerRows
        .map((r) => ({ key: r.key.trim(), value: r.value }))
        .filter((r) => r.key.length > 0)
        .map((r) => [r.key, r.value]),
    );
    const trimmedLimit = maxToolCalls.trim();
    const maxToolCallsValue = /^\d+$/.test(trimmedLimit) ? parseInt(trimmedLimit, 10) : undefined;
    const trimmedTimeout = timeoutInput.trim();
    const timeoutValue =
      /^\d+$/.test(trimmedTimeout) && parseInt(trimmedTimeout, 10) > 0 ? parseInt(trimmedTimeout, 10) : undefined;

    if (type === 'stdio') {
      const tokens = parseCommandLine(command);
      return {
        type: 'stdio',
        command: tokens[0] ?? '',
        args: tokens.length > 1 ? tokens.slice(1) : undefined,
        env: Object.keys(filledEnv).length > 0 ? filledEnv : undefined,
        allowAttachments,
        maxToolCalls: maxToolCallsValue,
        timeout: timeoutValue,
        disabledTools: disabledTools.length > 0 ? disabledTools : undefined,
      };
    }
    return {
      type: 'http',
      url: url.trim(),
      headers: Object.keys(filledHeaders).length > 0 ? filledHeaders : undefined,
      apiKey: apiKey.trim() || undefined,
      apiKeyExpression: apiKeyExpression.trim() || undefined,
      allowAttachments,
      maxToolCalls: maxToolCallsValue,
      timeout: timeoutValue,
      disabledTools: disabledTools.length > 0 ? disabledTools : undefined,
      ...(tlsTrust === 'pinned' ? { tlsTrust, ...(pinnedKey ? { pinnedKeySha256: pinnedKey } : {}) } : {}),
    };
  };

  /** Populates every Visual-mode field from a successfully parsed config (used by the JSON→Visual toggle and a JSON-mode Save). */
  const applyParsedToVisual = (value: ParsedMcpServerConfig): void => {
    setType(value.type);
    if (value.type === 'stdio') {
      setCommand(formatCommandLine(value.command ?? '', value.args));
      setUrl('');
      setApiKey('');
      setApiKeyExpression('');
      setHeaderRows([]);
      setEnvRows(rowsFromRecord(value.env));
    } else {
      setUrl(value.url ?? '');
      setCommand('');
      setEnvRows([]);
      setApiKey(value.apiKey ?? '');
      setApiKeyExpression(value.apiKeyExpression ?? '');
      setHeaderRows(rowsFromRecord(value.headers));
      setTlsTrust(value.tlsTrust ?? 'system');
      setPinnedKey(value.pinnedKeySha256);
    }
    setAllowAttachments(value.allowAttachments !== false);
    setMaxToolCalls(value.maxToolCalls !== undefined ? String(value.maxToolCalls) : '8');
    setTimeoutInput(value.timeout !== undefined ? String(value.timeout) : '');
    setDisabledTools(value.disabledTools ?? []);
    if (value.name !== undefined) setName(value.name);
  };

  /** (Re)loads the server's tools — the saved config is what gets connected, not unsaved edits. */
  const loadTools = () => {
    if (!server) return;
    setToolsStatus(undefined);
    void listTools(server.id).then(setToolsStatus);
  };

  const handleModeChange = (_event: React.SyntheticEvent, newMode: FormMode) => {
    if (newMode === mode) return;
    if (newMode === 'json') {
      setJsonText(serializeSingleServerJson(buildParsedFromVisual()));
      setJsonError(undefined);
      setMode('json');
      return;
    }
    // JSON → Visual/Tools: blocked with an inline error on invalid JSON —
    // never land on a Visual view of broken JSON. (Visual ↔ Tools share the
    // same field state, so they switch freely.)
    if (mode === 'json') {
      const result = parseMcpServerConfigJson(jsonText);
      if (!result.ok) {
        setJsonError(result.error);
        return;
      }
      applyParsedToVisual(result.value);
      setJsonError(undefined);
    }
    setMode(newMode);
    if (newMode === 'tools') loadTools();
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
    const enabled = server ? (fresh?.enabled ?? server.enabled) : true;

    let input: NewMcpServerInput;

    if (mode === 'json') {
      const parsed = parseMcpServerConfigJson(jsonText);
      if (!parsed.ok) {
        setJsonError(parsed.error);
        return;
      }
      setJsonError(undefined);
      // A wrapped-shape paste (`{"gmail": {...}}`) names the server — adopt
      // it into the Name field so what's shown matches what gets saved.
      if (parsed.value.name !== undefined && parsed.value.name !== name) setName(parsed.value.name);
      const resolvedName = (parsed.value.name ?? name).trim();
      input = {
        name: resolvedName,
        type: parsed.value.type,
        command: parsed.value.type === 'stdio' ? parsed.value.command : undefined,
        args: parsed.value.type === 'stdio' ? parsed.value.args : undefined,
        url: parsed.value.type === 'http' ? parsed.value.url : undefined,
        headers: parsed.value.type === 'http' ? parsed.value.headers : undefined,
        env: parsed.value.type === 'stdio' ? parsed.value.env : undefined,
        apiKey: parsed.value.type === 'http' ? parsed.value.apiKey : undefined,
        apiKeyExpression: parsed.value.type === 'http' ? parsed.value.apiKeyExpression : undefined,
        enabled,
        allowAttachments: parsed.value.allowAttachments,
        maxToolCalls: parsed.value.maxToolCalls,
        timeout: parsed.value.timeout,
        tlsTrust: parsed.value.type === 'http' ? parsed.value.tlsTrust : undefined,
        pinnedKeySha256: parsed.value.type === 'http' ? parsed.value.pinnedKeySha256 : undefined,
        disabledTools: parsed.value.disabledTools,
      };
      const result = validateMcpServerInput(input);
      if (!result.valid) {
        setErrors(result.errors);
        return;
      }
      setErrors({});
    } else {
      // Env rows: keys are required (trimmed), values optional; rows with an
      // empty key are silently dropped. Duplicate keys are a dialog-level
      // error (the rows are validated here, not in the built record).
      const filledEnvRows = envRows
        .map((row) => ({ key: row.key.trim(), value: row.value }))
        .filter((row) => row.key.length > 0);
      let envError: string | undefined;
      const seenEnvKeys = new Set<string>();
      for (const row of filledEnvRows) {
        if (seenEnvKeys.has(row.key)) {
          envError = 'Duplicate environment variable name';
          break;
        }
        seenEnvKeys.add(row.key);
      }

      // Header rows: same shape as env rows, but header names are
      // case-insensitive — "X-Key" and "x-key" collide.
      const filledHeaderRows = headerRows
        .map((row) => ({ key: row.key.trim(), value: row.value }))
        .filter((row) => row.key.length > 0);
      let headersError: string | undefined;
      const seenHeaderKeys = new Set<string>();
      for (const row of filledHeaderRows) {
        const lower = row.key.toLowerCase();
        if (seenHeaderKeys.has(lower)) {
          headersError = 'Duplicate header name';
          break;
        }
        seenHeaderKeys.add(lower);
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

      // Timeout: an EMPTY field means "unset" (use the global default) and is
      // not an error; a non-empty value must be a positive integer (0 has no
      // meaning for a duration, unlike the tool-call limit's 0 = unlimited).
      const trimmedTimeout = timeoutInput.trim();
      let timeoutValue: number | undefined;
      let timeoutError: string | undefined;
      if (trimmedTimeout === '') {
        timeoutValue = undefined;
      } else if (/^\d+$/.test(trimmedTimeout) && parseInt(trimmedTimeout, 10) > 0) {
        timeoutValue = parseInt(trimmedTimeout, 10);
      } else {
        timeoutError = 'Timeout must be a positive integer (milliseconds)';
      }

      input = {
        name: name.trim(),
        type,
        command: type === 'stdio' ? command.trim() : undefined,
        url: type === 'http' ? url.trim() : undefined,
        enabled,
        headers:
          type === 'http' && filledHeaderRows.length > 0
            ? Object.fromEntries(filledHeaderRows.map((row) => [row.key, row.value]))
            : undefined,
        // Per-server credentials: env for stdio only, apiKey for http only —
        // a type switch clears the other transport's field.
        env:
          type === 'stdio' && filledEnvRows.length > 0
            ? Object.fromEntries(filledEnvRows.map((row) => [row.key, row.value]))
            : undefined,
        apiKey: type === 'http' ? apiKey.trim() || undefined : undefined,
        apiKeyExpression: type === 'http' ? apiKeyExpression.trim() || undefined : undefined,
        allowAttachments,
        maxToolCalls: limitValue,
        timeout: timeoutValue,
        tlsTrust: type === 'http' && tlsTrust === 'pinned' ? 'pinned' : undefined,
        pinnedKeySha256: type === 'http' && tlsTrust === 'pinned' ? pinnedKey : undefined,
        disabledTools: disabledTools.length > 0 ? disabledTools : undefined,
      };
      const result = validateMcpServerInput(input);
      if (!result.valid || envError || headersError || limitError || timeoutError) {
        setErrors({
          ...result.errors,
          ...(envError ? { env: envError } : {}),
          ...(headersError ? { headers: headersError } : {}),
          ...(limitError ? { maxToolCalls: limitError } : {}),
          ...(timeoutError ? { timeout: timeoutError } : {}),
        });
        return;
      }
      setErrors({});
    }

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

  const toggleTool = (toolName: string, enabled: boolean) => {
    setDisabledTools((current) =>
      enabled ? current.filter((t) => t !== toolName) : current.includes(toolName) ? current : [...current, toolName],
    );
  };

  return (
    <Dialog open onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>{server ? 'Edit MCP Server' : 'Add MCP Server'}</DialogTitle>
      <DialogContent>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 1 }}>
          <Tabs value={mode} onChange={handleModeChange} aria-label="Edit mode">
            <Tab value="visual" label="Visual" aria-label="Visual mode" />
            {server && <Tab value="tools" label="Tools" aria-label="Tools" />}
            <Tab value="json" label="Edit (JSON)" aria-label="Edit (JSON) mode" />
          </Tabs>

          {mode !== 'tools' && (
            <TextField
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              error={Boolean(errors.name)}
              helperText={errors.name}
              placeholder="My MCP Server"
            />
          )}

          {mode === 'tools' && (
            <McpToolsTab
              status={toolsStatus}
              disabledTools={disabledTools}
              onToggleTool={toggleTool}
              onRetry={loadTools}
            />
          )}

          {mode === 'visual' ? (
            <>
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
                hideName
              />

              {type === 'stdio' && (
                <KeyValueRows
                  rows={envRows}
                  label="Environment variables"
                  keyPlaceholder="NAME"
                  valuePlaceholder="value"
                  ariaPrefix="Env"
                  addLabel="Add variable"
                  errorTestId="mcp-env-error"
                  error={errors.env}
                  onUpdateRow={updateEnvRow}
                  onRemoveRow={removeEnvRow}
                  onAddRow={() => setEnvRows((rows) => [...rows, { key: '', value: '' }])}
                />
              )}

              {type === 'http' && (
                <>
                  <ApiKeyField
                    id="mcp-api-key"
                    label="API key"
                    secret={apiKey}
                    onSecretChange={setApiKey}
                    expression={apiKeyExpression}
                    onExpressionChange={setApiKeyExpression}
                    expressionError={errors.apiKeyExpression}
                    secretHelperText="Sent as Authorization: Bearer <key> on every request."
                  />
                  <KeyValueRows
                    rows={headerRows}
                    label="Headers"
                    keyPlaceholder="Header-Name"
                    valuePlaceholder="value"
                    ariaPrefix="Header"
                    addLabel="Add header"
                    errorTestId="mcp-headers-error"
                    error={errors.headers}
                    helperText="If you set both an API key and a custom Authorization header, the API key wins."
                    onUpdateRow={updateHeaderRow}
                    onRemoveRow={removeHeaderRow}
                    onAddRow={() => setHeaderRows((rows) => [...rows, { key: '', value: '' }])}
                  />
                  <TextField
                    select
                    label="Certificate trust"
                    value={tlsTrust}
                    onChange={(e) => setTlsTrust(e.target.value as McpTlsTrust)}
                    helperText={
                      tlsTrust === 'pinned'
                        ? "Self-signed allowed. The server's public key is pinned on the first successful connection and you'll be warned if it changes."
                        : 'The server certificate must be trusted by the system certificate authorities.'
                    }
                  >
                    <MenuItem value="system">System certificate authorities</MenuItem>
                    <MenuItem value="pinned">Pin server key (self-signed)</MenuItem>
                  </TextField>
                  {tlsTrust === 'pinned' && pinnedKey && (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography
                        variant="caption"
                        data-testid="mcp-pinned-key"
                        sx={{ fontFamily: 'monospace', wordBreak: 'break-all', flex: 1 }}
                      >
                        Pinned key (SHA-256): {pinnedKey}
                      </Typography>
                      <Button size="small" onClick={() => setPinnedKey(undefined)}>
                        Reset pin
                      </Button>
                    </Box>
                  )}
                </>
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

              <TextField
                label="Connection timeout (ms)"
                value={timeoutInput}
                onChange={(e) => setTimeoutInput(e.target.value)}
                inputProps={{ inputMode: 'numeric' }}
                error={Boolean(errors.timeout)}
                helperText={errors.timeout ?? 'Overrides the default connection timeout (15000 ms). Leave blank for the default.'}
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
            </>
          ) : (
            mode === 'json' && <McpJsonEditor value={jsonText} onChange={setJsonText} error={jsonError} />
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

export default McpServerForm;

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
import type { McpTransportType, NewMcpServerInput } from '../types';
import { useMcpStore } from '../stores/mcpStore';
import { validateMcpServerInput } from '../utils/mcpValidation';

interface AddMcpDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Add-server form (stdio command line or http URL). No edit dialog in v1 —
 * delete + re-add. Validation is client-side (pure util); the IPC handler
 * remains the authoritative owner.
 */
const AddMcpDialog: React.FC<AddMcpDialogProps> = ({ open, onClose }) => {
  const addServer = useMcpStore((s) => s.addServer);

  const [name, setName] = useState('');
  const [type, setType] = useState<McpTransportType>('stdio');
  const [command, setCommand] = useState('');
  const [url, setUrl] = useState('');
  const [errors, setErrors] = useState<{ name?: string; command?: string; url?: string }>({});
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setName('');
    setType('stdio');
    setCommand('');
    setUrl('');
    setErrors({});
  };

  const handleClose = () => {
    if (submitting) return;
    resetForm();
    onClose();
  };

  const handleSubmit = async () => {
    const input: NewMcpServerInput = {
      name: name.trim(),
      type,
      command: type === 'stdio' ? command.trim() : undefined,
      url: type === 'http' ? url.trim() : undefined,
      enabled: true,
    };
    const result = validateMcpServerInput(input);
    if (!result.valid) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await addServer(input);
      resetForm();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>Add MCP Server</DialogTitle>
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
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default AddMcpDialog;

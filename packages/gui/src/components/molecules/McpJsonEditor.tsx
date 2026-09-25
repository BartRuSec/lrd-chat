import React from 'react';
import { Box, TextField, Typography } from '@mui/material';

interface McpJsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

/**
 * The MCP dialog's "Edit (JSON)" view: a monospace multiline textarea for
 * one server's connection body, plus an inline parse-error line. The Name
 * field is NOT part of this — it stays a separate, always-visible field
 * owned by `McpServerForm` so there's no Name-vs-JSON-key ambiguity.
 */
const McpJsonEditor: React.FC<McpJsonEditorProps> = ({ value, onChange, error }) => (
  <Box>
    <TextField
      label="Server config (JSON)"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      multiline
      minRows={12}
      fullWidth
      error={Boolean(error)}
      sx={{ '& textarea': { fontFamily: 'monospace', fontSize: '0.85rem' } }}
    />
    {error && (
      <Typography variant="body2" color="error" data-testid="mcp-json-error" sx={{ mt: 1 }}>
        {error}
      </Typography>
    )}
  </Box>
);

export default McpJsonEditor;

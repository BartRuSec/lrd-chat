import React from 'react';
import { Box } from '@mui/material';
import CodeEditor from '../atoms/CodeEditor';

interface McpJsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  error?: string;
}

/**
 * The MCP dialog's "Edit (JSON)" view: a syntax-highlighted JSON editor for
 * one server's connection body, plus an inline parse-error line. The Name
 * field is NOT part of this — it stays a separate, always-visible field
 * owned by `McpServerForm` so there's no Name-vs-JSON-key ambiguity.
 */
const McpJsonEditor: React.FC<McpJsonEditorProps> = ({ value, onChange, error }) => (
  <Box>
    <CodeEditor
      language="json"
      value={value}
      onChange={onChange}
      ariaLabel="Server config (JSON)"
      minHeight="260px"
      error={error}
      errorTestId="mcp-json-error"
    />
  </Box>
);

export default McpJsonEditor;

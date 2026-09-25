import React from 'react';
import { FormControl, InputLabel, MenuItem, Select, TextField } from '@mui/material';
import type { McpTransportType } from '../../types';

interface McpConnectionFieldsProps {
  type: McpTransportType;
  onTypeChange: (type: McpTransportType) => void;
  name: string;
  onNameChange: (name: string) => void;
  command: string;
  onCommandChange: (command: string) => void;
  url: string;
  onUrlChange: (url: string) => void;
  errors: { name?: string; command?: string; url?: string };
  /** Suppresses the Name field — used when a caller renders Name itself outside this component (e.g. so it stays visible across a Visual/JSON mode toggle). Defaults to false. */
  hideName?: boolean;
}

/** The MCP dialog's Transport Select + Name + Command/URL trio (controlled). */
const McpConnectionFields: React.FC<McpConnectionFieldsProps> = ({
  type,
  onTypeChange,
  name,
  onNameChange,
  command,
  onCommandChange,
  url,
  onUrlChange,
  errors,
  hideName = false,
}) => (
  <>
<FormControl>
  <InputLabel id="mcp-type-label">Transport</InputLabel>
  <Select
    labelId="mcp-type-label"
    label="Transport"
    value={type}
    onChange={(e) => onTypeChange(e.target.value as McpTransportType)}
  >
    <MenuItem value="stdio">stdio (command)</MenuItem>
    <MenuItem value="http">http(s)</MenuItem>
  </Select>
</FormControl>

{!hideName && (
  <TextField
    label="Name"
    value={name}
    onChange={(e) => onNameChange(e.target.value)}
    error={Boolean(errors.name)}
    helperText={errors.name}
    placeholder="My MCP Server"
  />
)}

{type === 'stdio' ? (
  <TextField
    label="Command"
    value={command}
    onChange={(e) => onCommandChange(e.target.value)}
    error={Boolean(errors.command)}
    helperText={errors.command}
    placeholder="node /path/to/server.js --flag value"
  />
) : (
  <TextField
    label="URL"
    value={url}
    onChange={(e) => onUrlChange(e.target.value)}
    error={Boolean(errors.url)}
    helperText={errors.url}
    placeholder="https://mcp.example.com/sse"
  />
)}
  </>
);

export default McpConnectionFields;

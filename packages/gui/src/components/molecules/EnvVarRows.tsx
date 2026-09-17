import React from 'react';
import { Box, Button, IconButton, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';

export interface EnvVarRow {
  key: string;
  value: string;
}

interface EnvVarRowsProps {
  rows: EnvVarRow[];
  error?: string;
  onUpdateRow: (index: number, field: 'key' | 'value', value: string) => void;
  onRemoveRow: (index: number) => void;
  onAddRow: () => void;
}

/**
 * The stdio env key/value row editor: bordered container + "Environment
 * variables" label + row TextFields + per-row delete + "Add variable" + the
 * dialog-level error line.
 */
const EnvVarRows: React.FC<EnvVarRowsProps> = ({ rows, error, onUpdateRow, onRemoveRow, onAddRow }) => (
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
    {rows.map((row, i) => (
      <Box key={i} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 1 }}>
        <TextField
          size="small"
          value={row.key}
          onChange={(e) => onUpdateRow(i, 'key', e.target.value)}
          placeholder="NAME"
          inputProps={{ 'aria-label': `Env ${i + 1} key` }}
        />
        <TextField
          size="small"
          sx={{ flexGrow: 1 }}
          value={row.value}
          onChange={(e) => onUpdateRow(i, 'value', e.target.value)}
          placeholder="value"
          inputProps={{ 'aria-label': `Env ${i + 1} value` }}
        />
        <IconButton size="small" aria-label={`Remove env ${i + 1}`} onClick={() => onRemoveRow(i)}>
          <DeleteIcon fontSize="small" />
        </IconButton>
      </Box>
    ))}
    <Button
      size="small"
      startIcon={<AddIcon />}
      onClick={onAddRow}
    >
      Add variable
    </Button>
    {error && (
      <Typography variant="body2" color="error" data-testid="mcp-env-error">
        {error}
      </Typography>
    )}
  </Box>
);

export default EnvVarRows;

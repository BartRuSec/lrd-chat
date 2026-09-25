import React from 'react';
import { Box, Button, IconButton, TextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';

export interface KeyValueRow {
  key: string;
  value: string;
}

interface KeyValueRowsProps {
  rows: KeyValueRow[];
  /** Section label shown above the rows, e.g. "Environment variables" or "Headers". */
  label: string;
  keyPlaceholder: string;
  valuePlaceholder: string;
  /** Used to build each row's aria-labels: `${ariaPrefix} ${i + 1} key/value`. */
  ariaPrefix: string;
  addLabel: string;
  errorTestId: string;
  helperText?: React.ReactNode;
  error?: string;
  onUpdateRow: (index: number, field: 'key' | 'value', value: string) => void;
  onRemoveRow: (index: number) => void;
  onAddRow: () => void;
}

/**
 * Generic key/value row editor: bordered container + label + row TextFields
 * + per-row delete + an "add row" button + a dialog-level error line.
 * Used for both stdio env vars and http headers in the MCP server dialog.
 */
const KeyValueRows: React.FC<KeyValueRowsProps> = ({
  rows,
  label,
  keyPlaceholder,
  valuePlaceholder,
  ariaPrefix,
  addLabel,
  errorTestId,
  helperText,
  error,
  onUpdateRow,
  onRemoveRow,
  onAddRow,
}) => (
  <Box
    sx={{
      border: '1px solid',
      borderColor: 'divider',
      borderRadius: 1,
      p: 1.5,
    }}
  >
    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
      {label}
    </Typography>
    {rows.map((row, i) => (
      <Box key={i} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 1 }}>
        <TextField
          size="small"
          value={row.key}
          onChange={(e) => onUpdateRow(i, 'key', e.target.value)}
          placeholder={keyPlaceholder}
          inputProps={{ 'aria-label': `${ariaPrefix} ${i + 1} key` }}
        />
        <TextField
          size="small"
          sx={{ flexGrow: 1 }}
          value={row.value}
          onChange={(e) => onUpdateRow(i, 'value', e.target.value)}
          placeholder={valuePlaceholder}
          inputProps={{ 'aria-label': `${ariaPrefix} ${i + 1} value` }}
        />
        <IconButton size="small" aria-label={`Remove ${ariaPrefix.toLowerCase()} ${i + 1}`} onClick={() => onRemoveRow(i)}>
          <DeleteIcon fontSize="small" />
        </IconButton>
      </Box>
    ))}
    <Button size="small" startIcon={<AddIcon />} onClick={onAddRow}>
      {addLabel}
    </Button>
    {helperText && (
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
        {helperText}
      </Typography>
    )}
    {error && (
      <Typography variant="body2" color="error" data-testid={errorTestId}>
        {error}
      </Typography>
    )}
  </Box>
);

export default KeyValueRows;

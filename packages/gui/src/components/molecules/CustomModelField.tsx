import React from 'react';
import { Box, Button, TextField } from '@mui/material';

interface CustomModelFieldProps {
  value: string;
  onChange: (value: string) => void;
  onLoad: () => void;
  onCancel: () => void;
}

/** Custom-model-name `TextField` with Cancel / Load model actions (Enter loads). */
const CustomModelField: React.FC<CustomModelFieldProps> = ({ value, onChange, onLoad, onCancel }) => (
  <Box sx={{ mt: 1 }}>
    <TextField
      size="small"
      fullWidth
      label="Model name"
      placeholder="e.g. meta/llama-3.1-405b-instruct"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onLoad();
        }
      }}
      helperText="Enter an model id/name that isn't in the list. It is loaded when you click Load."
      InputProps={{
        endAdornment: (
          <>
            <Button
              size="small"
              variant="text"
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={onLoad}
              disabled={!value.trim()}>
              Load model
            </Button>
          </>
        ),
      }}
      sx={{ '& .MuiAutocomplete-input': { padding: '4px 8px' } }}
    />
  </Box>
);

export default CustomModelField;

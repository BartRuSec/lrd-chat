import React from 'react';
import {
  Box,
  TextField,
  Button,
  Alert,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import type { ApiType, EndpointCheckResult } from '../../types';
import { formatEndpointError } from '../../utils/endpoint';
import SettingsSection from '../atoms/SettingsSection';

interface ConnectionSettingsSectionProps {
  localEndpoint: string;
  onEndpointChange: (value: string) => void;
  onEndpointBlur: () => void;
  endpointError: boolean;
  apiType: ApiType;
  onApiTypeChange: (apiType: ApiType) => void;
  localApiKey: string;
  onApiKeyChange: (value: string) => void;
  isTesting: boolean;
  onTest: () => void;
  lastCheck: EndpointCheckResult | null;
}

/**
 * The "Connection" settings card (endpoint, API type, API key, Test
 * connection, last-check alert). Purely controlled — all blur-autosave
 * state and handlers stay in `SettingsPanel` (the all-or-nothing save).
 */
const ConnectionSettingsSection: React.FC<ConnectionSettingsSectionProps> = ({
  localEndpoint,
  onEndpointChange,
  onEndpointBlur,
  endpointError,
  apiType,
  onApiTypeChange,
  localApiKey,
  onApiKeyChange,
  isTesting,
  onTest,
  lastCheck,
}) => (
  <SettingsSection title="Connection">
    <TextField
      fullWidth
      label="API Endpoint"
      id="api-endpoint"
      value={localEndpoint}
      onChange={(e) => onEndpointChange(e.target.value)}
      onBlur={() => onEndpointBlur()}
      variant="outlined"
      size="small"
      sx={{ mb: 2 }}
      aria-describedby="api-endpoint-help"
      error={endpointError}
      helperText={endpointError ? formatEndpointError('invalid-url') : 'e.g. http://localhost:8000/v1'}
    />

    <FormControl fullWidth size="small" sx={{ mb: 2 }}>
      <InputLabel id="api-type-label">API type</InputLabel>
      <Select
        labelId="api-type-label"
        id="api-type"
        value={apiType}
        label="API type"
        onChange={(event) => onApiTypeChange(event.target.value as ApiType)}
        inputProps={{ 'aria-label': 'API type' }}
      >
        <MenuItem value="openai">OpenAI</MenuItem>
        <MenuItem value="anthropic">Anthropic</MenuItem>
      </Select>
    </FormControl>
    <TextField
      fullWidth
      label="API Key"
      id="api-key"
      value={localApiKey}
      onChange={(e) => onApiKeyChange(e.target.value)}
      variant="outlined"
      size="small"
      inputProps={{
        type: 'password',
        autoComplete: 'off',
        spellCheck: false,
      }}
      sx={{ mb: 2 }}
      aria-describedby="api-key-help"
      helperText="Encrypted in your OS keychain; never shown or logged."
    />
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
      <Button
        variant="outlined"
        onClick={onTest}
        disabled={isTesting}
        aria-label="Test connection"
        startIcon={isTesting ? <CircularProgress size={16} /> : <CheckCircleIcon />}
      >
        {isTesting ? 'Testing…' : 'Test connection'}
      </Button>
    </Box>

    {lastCheck && !lastCheck.ok && lastCheck.errorKind && (
      <Alert severity="error" sx={{ mb: 2 }} aria-live="polite">
        {formatEndpointError(lastCheck.errorKind)}
      </Alert>
    )}

  </SettingsSection>
);

export default ConnectionSettingsSection;

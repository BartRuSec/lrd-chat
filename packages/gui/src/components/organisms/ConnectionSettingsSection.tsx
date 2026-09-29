import React, { useState } from 'react';
import {
  Box,
  TextField,
  Button,
  Alert,
  CircularProgress,
  FormControl,
  InputLabel,
  InputAdornment,
  IconButton,
  MenuItem,
  Select,
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import Visibility from '@mui/icons-material/Visibility';
import VisibilityOff from '@mui/icons-material/VisibilityOff';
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
  onApiKeyBlur: () => void;
  isTesting: boolean;
  onTest: () => void;
  lastCheck: EndpointCheckResult | null;
  /**
   * Embedding model id used for category auto-classification — reuses THIS
   * connection's endpoint/key, only the model differs (a chat model id is not
   * an embedding model id). Disabled when `apiType === 'anthropic'`:
   * Anthropic has no embeddings API at all, so there is no valid model id to
   * enter here regardless.
   */
  localEmbeddingsModel: string;
  onEmbeddingsModelChange: (value: string) => void;
  onEmbeddingsModelBlur: () => void;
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
  onApiKeyBlur,
  isTesting,
  onTest,
  lastCheck,
  localEmbeddingsModel,
  onEmbeddingsModelChange,
  onEmbeddingsModelBlur,
}) => {
  // Purely local UI state — masking is a display concern only, never
  // persisted and never read outside this field.
  const [showApiKey, setShowApiKey] = useState(false);

  return (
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
      onBlur={() => onApiKeyBlur()}
      variant="outlined"
      size="small"
      inputProps={{
        type: showApiKey ? 'text' : 'password',
        autoComplete: 'off',
        spellCheck: false,
      }}
      InputProps={{
        endAdornment: (
          <InputAdornment position="end">
            <IconButton
              aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
              onClick={() => setShowApiKey((prev) => !prev)}
              edge="end"
              size="small"
            >
              {showApiKey ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
            </IconButton>
          </InputAdornment>
        ),
      }}
      sx={{ mb: 2 }}
      aria-describedby="api-key-help"
      helperText="Encrypted in your OS keychain; never shown or logged."
    />
    <TextField
      fullWidth
      label="Embeddings model"
      id="embeddings-model"
      placeholder="e.g. text-embedding-3-small"
      value={apiType === 'anthropic' ? '' : localEmbeddingsModel}
      onChange={(e) => onEmbeddingsModelChange(e.target.value)}
      onBlur={() => onEmbeddingsModelBlur()}
      disabled={apiType === 'anthropic'}
      variant="outlined"
      size="small"
      sx={{ mb: 2 }}
      helperText={
        apiType === 'anthropic'
          ? 'Anthropic has no embeddings API — category auto-classification is unavailable on this connection.'
          : 'Used only for category auto-classification, over this same connection. Leave blank to disable it.'
      }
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
};

export default ConnectionSettingsSection;

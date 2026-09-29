import React, { useState } from 'react';
import {
  Box,
  TextField,
  Button,
  Alert,
  Autocomplete,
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
  /**
   * Model ids from this same connection's `GET /models` (the same list the
   * chat model selector uses — `useSettingsStore`'s `models`, refreshed on
   * connect/reconnect). An OpenAI-compatible `/models` listing usually mixes
   * chat and embedding models with no reliable way to tell them apart, so
   * this is offered as a picker, not a filtered/authoritative list — typing
   * a value not in it is still accepted (`freeSolo`).
   */
  availableModelIds: string[];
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
  availableModelIds,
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
    <Autocomplete
      freeSolo
      fullWidth
      size="small"
      disabled={apiType === 'anthropic'}
      options={availableModelIds}
      inputValue={apiType === 'anthropic' ? '' : localEmbeddingsModel}
      onInputChange={(_event, value) => onEmbeddingsModelChange(value)}
      sx={{ mb: 2 }}
      renderInput={(params) => (
        <TextField
          {...params}
          label="Embeddings model"
          id="embeddings-model"
          placeholder="e.g. text-embedding-3-small"
          variant="outlined"
          inputProps={{
            ...params.inputProps,
            onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
              params.inputProps.onBlur?.(e);
              onEmbeddingsModelBlur();
            },
          }}
          helperText={
            apiType === 'anthropic'
              ? 'Anthropic has no embeddings API — category auto-classification is unavailable on this connection.'
              : availableModelIds.length > 0
                ? 'Pick from this connection’s model list, or type an id it doesn’t list. Leave blank to disable auto-classification.'
                : 'Used only for category auto-classification, over this same connection. Leave blank to disable it.'
          }
        />
      )}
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

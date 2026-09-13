import React, { useState } from 'react';
import {
  Box,
  TextField,
  Typography,
  Slider,
  Button,
  Paper,
  Divider,
  Alert,
  Snackbar,
  CircularProgress,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
} from '@mui/material';
import SettingsIcon from '@mui/icons-material/Settings';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import { useSettings } from '../hooks/useSettings';
import type { EndpointCheckResult, ApiType } from '../types';
import { normalizeEndpoint, formatEndpointError } from '../utils/endpoint';
import { validateAllSettings } from '../utils/settingsValidation';
import type { FieldErrors } from '../utils/settingsValidation';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { THEME_SKIN_LABELS, THEME_SKINS } from '../theme';
import { useUiStore } from '../stores/uiStore';
import McpServersSection from './McpServersSection';
import type { ThemeSkin } from '../types';

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant. Respond in the same language as the user.';

const SettingsPanel: React.FC = () => {
  const {
    apiEndpoint,
    apiKey,
    systemPrompt,
    temperature,
    maxTokens,
    apiType,
    updateSetting,
    resetSettings,
    testConnection,
    resetForEndpointSwitch,
    checkBackendConnection,
  } = useSettings();
  const themeSkin = useUiStore((s) => s.theme.skin);
  const setThemeSkin = useUiStore((s) => s.setThemeSkin);

  const [localEndpoint, setLocalEndpoint] = useState(apiEndpoint);
  const [localApiKey, setLocalApiKey] = useState(apiKey || '');
  // The API key is restored from the encrypted store asynchronously after
  // mount — track the store value across renders so the field picks it up
  // (React's "adjust state when props change" pattern, no effect needed).
  const [lastStoreApiKey, setLastStoreApiKey] = useState(apiKey);
  if (apiKey !== lastStoreApiKey) {
    setLastStoreApiKey(apiKey);
    setLocalApiKey(apiKey || '');
  }
  const [localSystemPrompt, setLocalSystemPrompt] = useState(systemPrompt);
  const [localMaxTokens, setLocalMaxTokens] = useState(maxTokens);
  const [isTesting, setIsTesting] = useState(false);
  const [lastCheck, setLastCheck] = useState<EndpointCheckResult | null>(null);
  const [snackbar, setSnackbar] = useState<{ open: boolean; message: string; severity: 'success' | 'error' }>({
    open: false,
    message: '',
    severity: 'success',
  });
  // Per-field validation flags driving the MUI `error` red border. When any
  // guarded field is invalid the whole save is blocked (all-or-nothing).
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({
    endpoint: false,
    maxTokens: false,
  });

  const openSnackbar = (message: string, severity: 'success' | 'error') => {
    setSnackbar({ open: true, message, severity });
  };

  // Switching the API type is treated like an endpoint change: persist the
  // type, abort any in-flight generation and reset selectedModel/
  // connectionStatus, then reload the model list once — after the reset.
  const handleApiTypeChange = async (value: ApiType) => {
    if (value === apiType) return;
    updateSetting('apiType', value);
    try {
      await resetForEndpointSwitch();
      void checkBackendConnection();
    } catch (e) {
      console.error('Failed to reset state after API type switch:', e);
    }
  };

  const handleTest = async () => {
    // Double-click guard: a single probe per attempt. Clear any prior alert so
    // there is at most one Alert per attempt.
    if (isTesting) return;
    setSnackbar({ open: false, message: '', severity: 'success' });
    setIsTesting(true);
    const endpoint = normalizeEndpoint(localEndpoint);
    try {
      const result = await testConnection(endpoint, localApiKey);
      setLastCheck(result);
      if (result.ok) {
        openSnackbar('Connected.', 'success');
      } else {
        const message = result.errorKind ? formatEndpointError(result.errorKind) : 'Could not connect to the AI endpoint.';
        openSnackbar(message, 'error');
      }
    } catch {
      openSnackbar(formatEndpointError('unknown'), 'error');
    } finally {
      setIsTesting(false);
    }
  };

  // Autosave on field blur — synchronous and immediate (no debounce). If any
  // guarded field (apiEndpoint / maxTokens) is invalid the whole save is
  // blocked: the offending field(s) get a red border and NOTHING is persisted
  // until every guarded field is valid.
  const handleSaveOnBlur = (): boolean => {
    const { allValid, errors } = validateAllSettings(localEndpoint, localMaxTokens);
    if (!allValid) {
      setFieldErrors(errors);   // red borders; NOTHING is persisted
      return false;
    }
    setFieldErrors({ endpoint: false, maxTokens: false });
    updateSetting('apiEndpoint', normalizeEndpoint(localEndpoint));
    // Race guard: only persist the API key when the store already holds one.
    // loadStoredApiKey() populates the store asynchronously on mount — blurring
    // before it resolves would otherwise unlink the encrypted key file.
    if (apiKey) updateSetting('apiKey', localApiKey);
    updateSetting('systemPrompt', localSystemPrompt);
    updateSetting('maxTokens', localMaxTokens);
    // selectedModel is already persisted through the store — no action needed.
    return true;
  };

  const handleReset = () => {
    resetSettings();
    setLocalEndpoint(DEFAULT_API_ENDPOINT);
    setLocalApiKey('');
    setLocalSystemPrompt(DEFAULT_SYSTEM_PROMPT);
    setLocalMaxTokens(4096);
    setLastCheck(null);
    setFieldErrors({ endpoint: false, maxTokens: false });
    openSnackbar('Settings reset to defaults', 'success');
  };

  return (
    <Paper
      elevation={0}
      sx={{
        p: 3,
        height: '100%',
        overflow: 'auto',
        backgroundColor: 'transparent',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 3 }}>
        <SettingsIcon />
        <Typography variant="h6">Settings</Typography>
      </Box>

      <Divider sx={{ mb: 3 }} />

      <Box sx={{ mb: 3 }}>
        <McpServersSection />
      </Box>
      <Divider sx={{ mb: 3 }} />

      <Typography variant="subtitle1" sx={{ mb: 1, fontWeight: 600 }}>
        Appearance
      </Typography>
      <FormControl fullWidth size="small" sx={{ mb: 3 }}>
        <InputLabel id="theme-skin-label">Color skin</InputLabel>
        <Select
          labelId="theme-skin-label"
          id="theme-skin"
          value={themeSkin}
          label="Color skin"
          onChange={(event) => setThemeSkin(event.target.value as ThemeSkin)}
          inputProps={{ 'aria-label': 'Color skin' }}
        >
          {THEME_SKINS.map((skin) => (
            <MenuItem key={skin} value={skin}>{THEME_SKIN_LABELS[skin]}</MenuItem>
          ))}
        </Select>
      </FormControl>

      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        API Endpoint
      </Typography>
      <TextField
        fullWidth
        value={localEndpoint}
        onChange={(e) => setLocalEndpoint(e.target.value)}
        onBlur={async () => {
          const saved = handleSaveOnBlur();
          if (saved && normalizeEndpoint(localEndpoint) !== apiEndpoint) {
            setSnackbar((prev) => ({ ...prev, open: false }));
            try {
              await resetForEndpointSwitch();
              void checkBackendConnection();
            } catch (e) {
              console.error('Failed to reset state after endpoint switch:', e);
            }
          }
        }}
        variant="outlined"
        size="small"
        inputProps={{ id: 'api-endpoint' }}
        sx={{ mb: 3 }}
        aria-label="API endpoint"
        aria-describedby="api-endpoint-help"
        error={fieldErrors.endpoint}
        helperText={fieldErrors.endpoint ? formatEndpointError('invalid-url') : 'e.g. http://localhost:8000/v1'}
      />
    
      <FormControl fullWidth size="small" sx={{ mb: 3 }}>
        <InputLabel id="api-type-label">API type</InputLabel>
        <Select
          labelId="api-type-label"
          id="api-type"
          value={apiType}
          label="API type"
          onChange={(event) => handleApiTypeChange(event.target.value as ApiType)}
          inputProps={{ 'aria-label': 'API type' }}
        >
          <MenuItem value="openai">OpenAI</MenuItem>
          <MenuItem value="anthropic">Anthropic</MenuItem>
        </Select>
      </FormControl>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 3 }}>
        <Button
          variant="outlined"
          onClick={handleTest}
          disabled={isTesting}
          aria-label="Test connection"
          startIcon={isTesting ? <CircularProgress size={16} /> : <CheckCircleIcon />}
        >
          {isTesting ? 'Testing…' : 'Test connection'}
        </Button>
      </Box>

      {lastCheck && !lastCheck.ok && lastCheck.errorKind && (
        <Alert severity="error" sx={{ mb: 3 }} aria-live="polite">
          {formatEndpointError(lastCheck.errorKind)}
        </Alert>
      )}
      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        API Key / Bearer Token
      </Typography>
      <TextField
        fullWidth
        value={localApiKey}
        onChange={(e) => setLocalApiKey(e.target.value)}
        variant="outlined"
        size="small"
        inputProps={{
          id: 'api-key',
          type: 'password',
          autoComplete: 'off',
          spellCheck: false,
        }}
        sx={{ mb: 1 }}
        aria-label="API key"
        aria-describedby="api-key-help"
      />
      <Typography variant="caption" id="api-key-help" color="text.secondary">
        Encrypted in your OS keychain; never shown or logged.
      </Typography>

      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        System Prompt
      </Typography>
      <TextField
        fullWidth
        value={localSystemPrompt}
        onChange={(e) => setLocalSystemPrompt(e.target.value)}
        variant="outlined"
        size="small"
        multiline
        minRows={3}
        maxRows={6}
        sx={{ mb: 3 }}
      />

      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        Temperature: {temperature}
      </Typography>
      <Slider
        value={temperature}
        onChange={(_, value) => updateSetting('temperature', value as number)}
        min={0}
        max={1}
        step={0.1}
        marks
        valueLabelDisplay="auto"
        sx={{ mb: 3 }}
      />

      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        Max Tokens
      </Typography>
      <TextField
        fullWidth
        type="number"
        value={localMaxTokens}
        onChange={(e) => setLocalMaxTokens(Number(e.target.value))}
        onBlur={handleSaveOnBlur}
        variant="outlined"
        size="small"
        inputProps={{ id: 'max-tokens', min: 1, max: 8192 }}
        sx={{ mb: 3 }}
        error={fieldErrors.maxTokens}
        helperText={fieldErrors.maxTokens ? 'Enter a value between 1 and 8192' : undefined}
      />

      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="outlined" onClick={handleReset} sx={{ flexGrow: 1 }}>
          Reset
        </Button>
      </Box>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={snackbar.severity}
          onClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Paper>
  );
};

export default SettingsPanel;

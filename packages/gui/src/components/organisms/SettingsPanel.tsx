import React, { useState } from 'react';
import { Box, Typography, Paper } from '@mui/material';
import SettingsSnack, { type SettingsSnackbarState } from '../molecules/SettingsSnack';
import SettingsIcon from '@mui/icons-material/Settings';
import { useSettings } from '../../hooks/useSettings';
import type { EndpointCheckResult, ApiType } from '../../types';
import { normalizeEndpoint, formatEndpointError } from '../../utils/endpoint';
import { validateAllSettings } from '../../utils/settingsValidation';
import type { FieldErrors } from '../../utils/settingsValidation';
import { DEFAULT_API_ENDPOINT } from '@lrdchat/constants';
import { DEFAULT_CONTEXT_TOKENS } from '../../utils/messageWindow';
import { useUiStore } from '../../stores/uiStore';
import McpServersSection from './McpServersSection';
import AttachmentsSection from './AttachmentsSection';
import ConnectionSettingsSection from './ConnectionSettingsSection';
import GenerationSettingsSection from './GenerationSettingsSection';
import AppearanceSettingsSection from './AppearanceSettingsSection';

const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant. Respond in the same language as the user.';

/**
 * The Settings panel. Single owner of all blur-autosave local state and the
 * all-or-nothing `handleSaveOnBlur`; the individual cards are controlled
 * organisms (`ConnectionSettingsSection`, `GenerationSettingsSection`,
 * `AppearanceSettingsSection`) plus the `McpServersSection` and
 * `AttachmentsSection` organisms.
 */
const SettingsPanel: React.FC = () => {
  const {
    apiEndpoint,
    apiKey,
    systemPrompt,
    temperature,
    maxTokens,
    contextTokens,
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
  // Both token fields are held as strings so the user can clear them entirely
  // (a numeric state would snap an emptied field back to 0).
  const [localMaxTokens, setLocalMaxTokens] = useState(String(maxTokens));
  const [localContextTokens, setLocalContextTokens] = useState(String(contextTokens ?? DEFAULT_CONTEXT_TOKENS));
  const [isTesting, setIsTesting] = useState(false);
  const [lastCheck, setLastCheck] = useState<EndpointCheckResult | null>(null);
  const [snackbar, setSnackbar] = useState<SettingsSnackbarState>({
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

  // Digits only, and no leading zeros — typing into a field showing "0" would
  // otherwise produce values like "032638".
  const toDigits = (value: string) => value.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '');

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
    updateSetting('maxTokens', Number(localMaxTokens));
    // contextTokens is not a guarded field: rather than blocking the save (or
    // persisting a 0), an unparseable value snaps the field back to the stored
    // one, so what is shown never diverges from what the app uses.
    const ctx = Number(localContextTokens);
    if (Number.isInteger(ctx) && ctx >= 1) {
      updateSetting('contextTokens', ctx);
    } else {
      setLocalContextTokens(String(contextTokens ?? DEFAULT_CONTEXT_TOKENS));
    }
    // selectedModel is already persisted through the store — no action needed.
    return true;
  };

  // Endpoint blur = save-on-blur + (when the endpoint changed) reset the
  // endpoint-scoped state and reload the model list — after the reset.
  const handleEndpointBlur = async () => {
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
  };

  const handleReset = () => {
    resetSettings();
    setLocalEndpoint(DEFAULT_API_ENDPOINT);
    setLocalApiKey('');
    setLocalSystemPrompt(DEFAULT_SYSTEM_PROMPT);
    setLocalMaxTokens('4096');
    setLocalContextTokens(String(DEFAULT_CONTEXT_TOKENS));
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

      <McpServersSection />

      <AttachmentsSection />

      <ConnectionSettingsSection
        localEndpoint={localEndpoint}
        onEndpointChange={setLocalEndpoint}
        onEndpointBlur={() => void handleEndpointBlur()}
        endpointError={fieldErrors.endpoint}
        apiType={apiType}
        onApiTypeChange={(t) => void handleApiTypeChange(t)}
        localApiKey={localApiKey}
        onApiKeyChange={setLocalApiKey}
        isTesting={isTesting}
        onTest={() => void handleTest()}
        lastCheck={lastCheck}
      />

      <GenerationSettingsSection
        localSystemPrompt={localSystemPrompt}
        onSystemPromptChange={setLocalSystemPrompt}
        temperature={temperature}
        onTemperatureChange={(v) => updateSetting('temperature', v)}
        localMaxTokens={localMaxTokens}
        onMaxTokensChange={(v) => setLocalMaxTokens(toDigits(v))}
        maxTokensError={fieldErrors.maxTokens}
        localContextTokens={localContextTokens}
        onContextTokensChange={(v) => setLocalContextTokens(toDigits(v))}
        onBlur={handleSaveOnBlur}
      />

      <AppearanceSettingsSection themeSkin={themeSkin} onThemeSkinChange={setThemeSkin} />

      <SettingsSnack
        onReset={handleReset}
        snackbar={snackbar}
        onSnackbarClose={() => setSnackbar((prev) => ({ ...prev, open: false }))}
      />
    </Paper>
  );
};

export default SettingsPanel;

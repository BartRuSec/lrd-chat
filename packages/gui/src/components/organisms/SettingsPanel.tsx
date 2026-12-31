import React, { useState } from 'react';
import { Box, Button, CircularProgress, Typography, Paper } from '@mui/material';
import SettingsIcon from '@mui/icons-material/Settings';
import { useSettings } from '../../hooks/useSettings';
import { checkConnection } from '../../hooks/useConnection';
import { useUiStore } from '../../stores/uiStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useChatStore } from '../../stores/chatStore';
import { useCategories } from '../../hooks/useCategories';
import { eventsChannel } from '../../utils/eventsChannel';
import type { EndpointCheckResult, ApiType, EmbeddingsProvider, SettingsSnapshot } from '../../types';
import { normalizeEndpoint, formatEndpointError, describeCheckFailure } from '../../utils/endpoint';
import { validateAllSettings } from '../../utils/settingsValidation';
import type { FieldErrors } from '../../utils/settingsValidation';
import {
  DEFAULT_API_ENDPOINT,
  DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS,
  DEFAULT_LOCAL_EMBEDDING_MODEL_ID,
  EMBEDDING_MATCH_FLOOR,
  EMBEDDING_MATCH_MARGIN,
  MAX_FIRST_CHUNK_TIMEOUT_SECONDS,
} from '@lrd-chat/shared/constants';
import { DEFAULT_CONTEXT_TOKENS } from '../../utils/messageWindow';
import McpServersSection from './McpServersSection';
import AdvancedSettingsSection from './AdvancedSettingsSection';
import ConnectionSettingsSection from './ConnectionSettingsSection';
import EmbeddingsSettingsSection from './EmbeddingsSettingsSection';
import GenerationSettingsSection from './GenerationSettingsSection';
import AppearanceSettingsSection from './AppearanceSettingsSection';

const DEFAULT_SYSTEM_PROMPT = `You are a helpful assistant. **Follow these rules:**

1. **Prioritize Tools:** If you have access to tools (MCP) that can help answer the question (like a web search), **use them first** instead of relying solely on your internal knowledge.
2. **Admit Uncertainty:** If you do not have enough information to answer confidently, **clearly state that you don't know** or that the information might be outdated. Do not hallucinate facts.
3. **Language:** Always respond in the same language as the user's prompt.`;

/**
 * The Settings panel. Single owner of all blur-autosave local state and the
 * all-or-nothing `handleSaveOnBlur`; the individual cards are controlled
 * organisms (`ConnectionSettingsSection`, `GenerationSettingsSection`,
 * `AppearanceSettingsSection`) plus the `McpServersSection` and
 * `AdvancedSettingsSection` organisms.
 */
const SettingsPanel: React.FC = () => {
  const { settings, loaded, update: updateSetting, reset: resetSettings } = useSettings();

  // Settings mirror the main process — nothing meaningful renders until the
  // first response lands. The body — which owns every blur-autosave
  // `useState` field — mounts only AFTER load, so the field initializers run
  // against the real values, never empty placeholders.
  if (!loaded || !settings) {
    return (
      <Box sx={{ p: 3, display: 'flex', alignItems: 'center', gap: 1 }}>
        <CircularProgress size={20} />
        <Typography variant="body2">Loading settings…</Typography>
      </Box>
    );
  }

  return (
    <SettingsPanelBody
      settings={settings}
      updateSetting={updateSetting}
      resetSettings={resetSettings}
    />
  );
};

const SettingsPanelBody: React.FC<{
  settings: SettingsSnapshot;
  updateSetting: ReturnType<typeof useSettings>['update'];
  resetSettings: ReturnType<typeof useSettings>['reset'];
}> = ({ settings, updateSetting, resetSettings }) => {
  const {
    apiEndpoint,
    apiKey,
    apiKeyExpression,
    systemPrompt,
    temperature,
    maxTokens,
    contextTokens,
    firstChunkTimeoutSeconds,
    apiType,
    embeddingsProvider,
    localEmbeddingsModelId,
    embeddingsModel,
    embeddingsMatchThreshold,
    embeddingsMatchMargin,
    autoClassifyEnabled,
  } = settings;
  const { categories } = useCategories();
  const themeSkin = useUiStore((s) => s.theme.skin);
  const setThemeSkin = useUiStore((s) => s.setThemeSkin);

  // Endpoint-scoped clean reset on an endpoint/API-type switch:
  // abort the active session's in-flight generation and clear the selected
  // model — a persisted setting, so it goes through the settings write.
  const resetForEndpointSwitch = async (): Promise<void> => {
    const activeSessionId = useSessionStore.getState().activeSessionId;
    if (activeSessionId) {
      // abortSession fires the backend abort AND settles the in-flight
      // sendMessage() Promise.race (superset of a raw abortStream).
      useChatStore.getState().abortSession(activeSessionId);
    }
    await updateSetting('selectedModel', '');
  };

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
  // The explicit Expression alternative (`${env:…}` / `${file:…}`) — never derived from the literal key.
  const [localApiKeyExpression, setLocalApiKeyExpression] = useState(apiKeyExpression || '');
  const [localEmbeddingsModel, setLocalEmbeddingsModel] = useState(embeddingsModel ?? '');
  const [localSystemPrompt, setLocalSystemPrompt] = useState(systemPrompt);
  // Both token fields are held as strings so the user can clear them entirely
  // (a numeric state would snap an emptied field back to 0).
  const [localMaxTokens, setLocalMaxTokens] = useState(String(maxTokens));
  const [localContextTokens, setLocalContextTokens] = useState(String(contextTokens ?? DEFAULT_CONTEXT_TOKENS));
  const [localFirstChunkTimeout, setLocalFirstChunkTimeout] = useState(
    String(firstChunkTimeoutSeconds ?? DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS),
  );
  const [isTesting, setIsTesting] = useState(false);
  const [lastCheck, setLastCheck] = useState<EndpointCheckResult | null>(null);
  // `EmbeddingsSettingsSection` buffers its threshold/margin fields as local text (so a mid-edit
  // "0." isn't snapped back by the committed numeric value); bumping this on reset remounts it,
  // which re-initializes that buffer from the just-reset defaults — the same "keyed remount
  // instead of a `setState`-in-effect sync" pattern `CategoryDialog` uses.
  const [embeddingsSectionKey, setEmbeddingsSectionKey] = useState(0);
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
    useUiStore.getState().showToast({ severity, message });
  };

  // Switching the API type is treated like an endpoint change: persist the
  // type, abort any in-flight generation and reset selectedModel/
  // connectionStatus, then reload the model list once — after the reset.
  const handleApiTypeChange = async (value: ApiType) => {
    if (value === apiType) return;
    const persisted = updateSetting('apiType', value);
    // Anthropic has no embeddings API at all — but that only matters when
    // auto-classification is actually using it (API mode). Local mode has
    // zero dependency on the chat connection, so switching to Anthropic
    // there changes nothing worth warning about.
    if (
      value === 'anthropic' &&
      embeddingsProvider === 'api' &&
      categories.some((c) => c.autoClassifyActive)
    ) {
      useUiStore.getState().showToast({
        severity: 'warning',
        message: 'Anthropic API — automatic categorization disabled for all categories.',
      });
    }
    try {
      await persisted; // the reset + model fetch must see the new type
      await resetForEndpointSwitch();
      void checkConnection();
    } catch (e) {
      console.error('Failed to reset state after API type switch:', e);
    }
  };

  const handleEmbeddingsProviderChange = (provider: EmbeddingsProvider): Promise<void> => {
    return updateSetting('embeddingsProvider', provider);
  };

  const handleLocalEmbeddingsModelIdChange = async (modelId: string): Promise<void> => {
    await updateSetting('localEmbeddingsModelId', modelId);
  };

  const handleTest = async () => {
    // Double-click guard: a single probe per attempt. Clear any prior alert so
    // there is at most one Alert per attempt.
    if (isTesting) return;
    setIsTesting(true);
    const endpoint = normalizeEndpoint(localEndpoint);
    try {
      const result = await eventsChannel().testConnection(endpoint, localApiKey, apiType, localApiKeyExpression.trim());
      setLastCheck(result);
      if (result.ok) {
        openSnackbar('Connected.', 'success');
      } else {
        const message = describeCheckFailure(result) ?? 'Could not connect to the AI endpoint.';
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
  const handleSaveOnBlur = async (): Promise<boolean> => {
    const { allValid, errors } = validateAllSettings(localEndpoint, localMaxTokens);
    if (!allValid) {
      setFieldErrors(errors);   // red borders; NOTHING is persisted
      return false;
    }
    setFieldErrors({ endpoint: false, maxTokens: false });
    // The store round-trips every write through the main process and
    // refreshes local state from the response — NOT optimistically — so each
    // write is awaited to guarantee the on-disk state is updated before the
    // blur returns.
    await updateSetting('apiEndpoint', normalizeEndpoint(localEndpoint));
    // The shell mounts this body only after the first settings response, so
    // the API key field always starts from the restored (possibly empty)
    // value — no separate "loaded" flag needed here.
    // Never write the literal in Expression mode (it isn't even loaded there), and skip no-op writes — each one touches the keychain.
    if (!localApiKeyExpression.trim() && localApiKey !== (apiKey || '')) await updateSetting('apiKey', localApiKey);
    await updateSetting('apiKeyExpression', localApiKeyExpression.trim());
    await updateSetting('embeddingsModel', localEmbeddingsModel.trim());
    await updateSetting('systemPrompt', localSystemPrompt);
    await updateSetting('maxTokens', Number(localMaxTokens));
    // contextTokens is not a guarded field: rather than blocking the save (or
    // persisting a 0), an unparseable value snaps the field back to the stored
    // one, so what is shown never diverges from what the app uses.
    const ctx = Number(localContextTokens);
    if (Number.isInteger(ctx) && ctx >= 1) {
      await updateSetting('contextTokens', ctx);
    } else {
      setLocalContextTokens(String(contextTokens ?? DEFAULT_CONTEXT_TOKENS));
    }
    // Same snap-back rule as contextTokens for the response timeout.
    const timeoutSeconds = Number(localFirstChunkTimeout);
    if (Number.isInteger(timeoutSeconds) && timeoutSeconds >= 1 && timeoutSeconds <= MAX_FIRST_CHUNK_TIMEOUT_SECONDS) {
      await updateSetting('firstChunkTimeoutSeconds', timeoutSeconds);
    } else {
      setLocalFirstChunkTimeout(String(firstChunkTimeoutSeconds ?? DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS));
    }
    // selectedModel is already persisted through the store — no action needed.
    return true;
  };

  // Endpoint blur = save-on-blur + (when the endpoint changed) reset the
  // endpoint-scoped state and reload the model list — after the reset.
  const handleEndpointBlur = async () => {
    const saved = await handleSaveOnBlur();
    if (saved && normalizeEndpoint(localEndpoint) !== apiEndpoint) {
      try {
        await resetForEndpointSwitch();
        void checkConnection();
      } catch (e) {
        console.error('Failed to reset state after endpoint switch:', e);
      }
    }
  };

  // Save from the System Prompt dialog. Writes straight to the store — it
  // must NOT go through `handleSaveOnBlur`, whose all-or-nothing validation
  // (endpoint + maxTokens) could silently drop the prompt on an unrelated
  // invalid field. `localSystemPrompt` is kept in sync too, so a later blur
  // on another field (which re-persists `localSystemPrompt`) can't clobber
  // this save with a stale pre-dialog value.
  const handleSaveSystemPrompt = (next: string) => {
    updateSetting('systemPrompt', next);
    setLocalSystemPrompt(next);
  };

  const handleReset = () => {
    void resetSettings();
    setLocalEndpoint(DEFAULT_API_ENDPOINT);
    setLocalApiKey('');
    setLocalApiKeyExpression('');
    setLocalEmbeddingsModel('');
    setLocalSystemPrompt(DEFAULT_SYSTEM_PROMPT);
    setLocalMaxTokens('4096');
    setLocalContextTokens(String(DEFAULT_CONTEXT_TOKENS));
    setLocalFirstChunkTimeout(String(DEFAULT_FIRST_CHUNK_TIMEOUT_SECONDS));
    setLastCheck(null);
    setFieldErrors({ endpoint: false, maxTokens: false });
    setEmbeddingsSectionKey((k) => k + 1);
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

      <ConnectionSettingsSection
        localEndpoint={localEndpoint}
        onEndpointChange={setLocalEndpoint}
        onEndpointBlur={() => void handleEndpointBlur()}
        endpointError={fieldErrors.endpoint}
        apiType={apiType}
        onApiTypeChange={(t) => void handleApiTypeChange(t)}
        localApiKey={localApiKey}
        onApiKeyChange={setLocalApiKey}
        localApiKeyExpression={localApiKeyExpression}
        onApiKeyExpressionChange={setLocalApiKeyExpression}
        apiKeyDefaultExpression={!apiKey}
        onApiKeyExpressionCleared={() => void updateSetting('apiKeyExpression', '')}
        onApiKeyBlur={handleSaveOnBlur}
        localFirstChunkTimeout={localFirstChunkTimeout}
        onFirstChunkTimeoutChange={(v) => setLocalFirstChunkTimeout(toDigits(v))}
        onFirstChunkTimeoutBlur={handleSaveOnBlur}
        isTesting={isTesting}
        onTest={() => void handleTest()}
        lastCheck={lastCheck}
      />

      <GenerationSettingsSection
        localSystemPrompt={localSystemPrompt}
        onSaveSystemPrompt={handleSaveSystemPrompt}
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

      <EmbeddingsSettingsSection
        key={embeddingsSectionKey}
        embeddingsProvider={embeddingsProvider ?? 'local'}
        onEmbeddingsProviderChange={handleEmbeddingsProviderChange}
        apiType={apiType}
        localEmbeddingsModelId={localEmbeddingsModelId ?? DEFAULT_LOCAL_EMBEDDING_MODEL_ID}
        onLocalEmbeddingsModelIdChange={handleLocalEmbeddingsModelIdChange}
        localApiEmbeddingsModel={localEmbeddingsModel}
        onApiEmbeddingsModelChange={setLocalEmbeddingsModel}
        onApiEmbeddingsModelBlur={handleSaveOnBlur}
        matchThreshold={embeddingsMatchThreshold ?? EMBEDDING_MATCH_FLOOR}
        onMatchThresholdChange={(value) => updateSetting('embeddingsMatchThreshold', value)}
        matchMargin={embeddingsMatchMargin ?? EMBEDDING_MATCH_MARGIN}
        onMatchMarginChange={(value) => updateSetting('embeddingsMatchMargin', value)}
        autoClassifyEnabled={autoClassifyEnabled ?? true}
        onAutoClassifyEnabledChange={(value) => updateSetting('autoClassifyEnabled', value)}
      />

      <AdvancedSettingsSection />

      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button variant="outlined" onClick={handleReset} sx={{ flexGrow: 1 }}>
          Reset
        </Button>
      </Box>
    </Paper>
  );
};

export default SettingsPanel;

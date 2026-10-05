import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  CircularProgress,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  CALIBRATION_MIN_ACTIVE_CATEGORIES,
  CALIBRATION_MIN_SESSIONS_PER_CATEGORY,
  CALIBRATION_MIN_TOTAL_SESSIONS,
  EMBEDDING_MATCH_FLOOR,
  EMBEDDING_MATCH_MARGIN,
  EMBEDDINGS_MODEL_SWITCH_CONFIRM_THRESHOLD,
} from '@lrdchat/constants';
import type { ApiType, CalibrationEligibility, CalibrationOutcome, EmbeddingsProvider, LocalEmbeddingModelStatus } from '../../types';
import { requireElectron } from '../../utils/requireElectron';
import { useSettingsStore } from '../../stores/settingsStore';
import { isEmbeddingsReady, isAutoClassifyEnabled } from '../../hooks/useSettings';
import SettingsSection from '../atoms/SettingsSection';
import InfoTooltip from '../atoms/InfoTooltip';
import CalibrateMatchDialog from './CalibrateMatchDialog';
import SwitchEmbeddingsModelDialog from './SwitchEmbeddingsModelDialog';

interface EmbeddingsSettingsSectionProps {
  embeddingsProvider: EmbeddingsProvider;
  onEmbeddingsProviderChange: (provider: EmbeddingsProvider) => void;
  apiType: ApiType;
  localEmbeddingsModelId: string;
  onLocalEmbeddingsModelIdChange: (modelId: string) => void;
  localApiEmbeddingsModel: string;
  onApiEmbeddingsModelChange: (value: string) => void;
  onApiEmbeddingsModelBlur: () => void;
  matchThreshold: number;
  onMatchThresholdChange: (value: number) => void;
  matchMargin: number;
  onMatchMarginChange: (value: number) => void;
  autoClassifyEnabled: boolean;
  onAutoClassifyEnabledChange: (value: boolean) => void;
}

/**
 * The "Category auto-classification" settings card: a Local/API toggle,
 * then either the curated local-model picker + explicit Download action, or
 * a plain API-mode model-id field. Decoupled from `ConnectionSettingsSection`
 * — Local mode has zero dependency on the chat connection at all.
 */
const EmbeddingsSettingsSection: React.FC<EmbeddingsSettingsSectionProps> = ({
  embeddingsProvider,
  onEmbeddingsProviderChange,
  apiType,
  localEmbeddingsModelId,
  onLocalEmbeddingsModelIdChange,
  localApiEmbeddingsModel,
  onApiEmbeddingsModelChange,
  onApiEmbeddingsModelBlur,
  matchThreshold,
  onMatchThresholdChange,
  matchMargin,
  onMatchMarginChange,
  autoClassifyEnabled,
  onAutoClassifyEnabledChange,
}) => {
  const [models, setModels] = useState<LocalEmbeddingModelStatus[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [calibrationEligibility, setCalibrationEligibility] = useState<CalibrationEligibility | null>(null);
  const [calibrateDialogOpen, setCalibrateDialogOpen] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [calibrationOutcome, setCalibrationOutcome] = useState<CalibrationOutcome | 'error' | null>(null);
  const [rebuildPendingCount, setRebuildPendingCount] = useState(0);
  const [pendingSwitch, setPendingSwitch] = useState<{ kind: 'provider'; value: EmbeddingsProvider } | { kind: 'local-model'; value: string } | null>(
    null,
  );
  // Free-typed text, not bound straight to the numeric prop — a plain number-bound TextField
  // would snap a mid-edit "0." back to "0" on every keystroke (the committed value round-trips
  // through `Number(...)`, dropping the trailing dot). The only two ways this value changes from
  // OUTSIDE the field's own typing are handled explicitly where they happen, not via a `useEffect`
  // sync (this codebase avoids `setState`-in-effect — see `CategoryDialog`'s keyed-remount note):
  // Calibration's Apply sets it directly in `handleApplyCalibration` below; a full Settings reset
  // remounts this whole component (`SettingsPanel` keys it on a reset counter).
  const [thresholdInput, setThresholdInput] = useState(String(matchThreshold));
  const [marginInput, setMarginInput] = useState(String(matchMargin));

  const localEmbeddingsModelReady = useSettingsStore((s) => s.localEmbeddingsModelReady);
  const storedEmbeddingsModel = useSettingsStore((s) => s.embeddingsModel);
  const embeddingsReady = isEmbeddingsReady({ embeddingsProvider, localEmbeddingsModelReady, apiType, embeddingsModel: storedEmbeddingsModel });
  const autoClassifyChecked = isAutoClassifyEnabled({ autoClassifyEnabled, embeddingsProvider, localEmbeddingsModelReady, apiType, embeddingsModel: storedEmbeddingsModel });

  const refreshModels = () => {
    requireElectron().listLocalEmbeddingModels()
      .then(setModels)
      .catch((e) => console.error('Failed to list local embedding models:', e));
  };

  useEffect(() => {
    refreshModels();
    requireElectron().checkCalibrationEligibility()
      .then(setCalibrationEligibility)
      .catch((e) => console.error('Failed to check calibration eligibility:', e));
  }, []);

  useEffect(() => {
    return requireElectron().onEmbedDownloadProgress((p) => {
      if (p.modelId !== localEmbeddingsModelId) return;
      if (p.status === 'progress' && p.loaded !== undefined && p.total !== undefined) {
        setProgress({ loaded: p.loaded, total: p.total });
      }
    });
  }, [localEmbeddingsModelId]);

  // No other UI shows this — a model/provider/dtype switch (or any membership change on a large
  // category) invalidates centroids silently; this is the only indicator that re-indexing is
  // happening in the background.
  useEffect(() => {
    return requireElectron().onCentroidRebuildStatus((status) => setRebuildPendingCount(status.pendingCount));
  }, []);

  const selected = models.find((m) => m.id === localEmbeddingsModelId);

  const handleDownload = () => {
    setDownloading(true);
    setProgress(null);
    requireElectron().downloadLocalEmbeddingModel(localEmbeddingsModelId)
      .then(() => {
        refreshModels();
        return useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
      })
      .catch((e) => console.error('Failed to download embedding model:', e))
      .finally(() => {
        setDownloading(false);
        setProgress(null);
      });
  };

  const handleDelete = () => {
    setDeleting(true);
    requireElectron().deleteLocalEmbeddingModel(localEmbeddingsModelId)
      .then(() => {
        refreshModels();
        return useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
      })
      .catch((e) => console.error('Failed to delete embedding model:', e))
      .finally(() => setDeleting(false));
  };

  const apiDisabledReason = apiType === 'anthropic' ? 'Requires an OpenAI-compatible connection — Anthropic has no embeddings API.' : '';

  // Checked in this order: a missing embeddings backend would otherwise be misreported as "not
  // enough categorized data" (eligibility is purely data-based and knows nothing about the
  // backend), which sends the user chasing the wrong problem.
  const calibrationDisabled = !embeddingsReady || !calibrationEligibility?.eligible;
  const calibrationDisabledReason = !embeddingsReady
    ? 'Set up an embeddings model below first.'
    : calibrationEligibility && !calibrationEligibility.eligible
      ? `Needs at least ${CALIBRATION_MIN_ACTIVE_CATEGORIES} categories with ${CALIBRATION_MIN_SESSIONS_PER_CATEGORY}+ categorized chats each, ${CALIBRATION_MIN_TOTAL_SESSIONS}+ in total. ` +
        `You currently have ${calibrationEligibility.qualifyingCategoryCount} qualifying categor${calibrationEligibility.qualifyingCategoryCount === 1 ? 'y' : 'ies'} ` +
        `and ${calibrationEligibility.totalLabeledSessions} categorized chats in them.`
      : '';

  // Unfiltered — every active category's current session count, not just the ones qualifying for
  // calibration (`calibrationEligibility.perCategory` already lists every active category). This
  // is exactly the set that would need re-embedding if the model/provider changes.
  const activeCategorySessionCount = calibrationEligibility?.perCategory.reduce((sum, r) => sum + r.count, 0) ?? 0;

  const commitSwitch = (next: NonNullable<typeof pendingSwitch>): void => {
    if (next.kind === 'provider') onEmbeddingsProviderChange(next.value);
    else onLocalEmbeddingsModelIdChange(next.value);

    // `updateSetting` (behind the two callbacks above) is a synchronous zustand `set`, so the
    // store already reflects the NEW provider/model here. Without this, nothing visibly happens
    // until the next chat message or Autoclassify run lazily calls `ensureCategoryEmbeddings` —
    // the re-indexing the "Switch anyway" warning promised would otherwise start silently, later.
    const settings = useSettingsStore.getState();
    requireElectron().refreshCentroids({
      embeddingsProvider: settings.embeddingsProvider,
      localEmbeddingsModelId: settings.localEmbeddingsModelId,
      apiEndpoint: settings.apiEndpoint,
      apiKey: settings.apiKey,
      apiType: settings.apiType,
      embeddingsModel: settings.embeddingsModel,
    }).catch((e) => console.error('Failed to refresh category centroids after switching embeddings:', e));
  };

  const guardedSwitch = (next: NonNullable<typeof pendingSwitch>): void => {
    if (activeCategorySessionCount > EMBEDDINGS_MODEL_SWITCH_CONFIRM_THRESHOLD) {
      setPendingSwitch(next);
    } else {
      commitSwitch(next);
    }
  };

  /** Digits and at most one decimal point — no sign (threshold/margin are never negative), comma accepted as a decimal separator and normalized to a dot. */
  const sanitizeDecimalInput = (raw: string): string => {
    let cleaned = raw.replace(',', '.').replace(/[^0-9.]/g, '');
    const firstDot = cleaned.indexOf('.');
    if (firstDot !== -1) cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '');
    return cleaned;
  };

  const handleThresholdInput = (raw: string): void => {
    const cleaned = sanitizeDecimalInput(raw);
    setThresholdInput(cleaned);
    const parsed = Number(cleaned);
    if (cleaned !== '' && cleaned !== '.' && !Number.isNaN(parsed)) onMatchThresholdChange(Math.min(1, Math.max(0, parsed)));
  };

  const handleMarginInput = (raw: string): void => {
    const cleaned = sanitizeDecimalInput(raw);
    setMarginInput(cleaned);
    const parsed = Number(cleaned);
    if (cleaned !== '' && cleaned !== '.' && !Number.isNaN(parsed)) onMatchMarginChange(Math.min(1, Math.max(0, parsed)));
  };

  const handleCalibrate = () => {
    setCalibrateDialogOpen(true);
    setCalibrating(true);
    setCalibrationOutcome(null);
    const settings = useSettingsStore.getState();
    requireElectron().calibrateMatching({
      embeddingsProvider: settings.embeddingsProvider,
      localEmbeddingsModelId: settings.localEmbeddingsModelId,
      apiEndpoint: settings.apiEndpoint,
      apiKey: settings.apiKey,
      apiType: settings.apiType,
      embeddingsModel: settings.embeddingsModel,
      matchThreshold,
      matchMargin,
      autoClassifyEnabled,
    })
      .then(setCalibrationOutcome)
      .catch((e) => {
        console.error('Failed to run match calibration:', e);
        setCalibrationOutcome('error');
      })
      .finally(() => setCalibrating(false));
  };

  const handleApplyCalibration = (threshold: number, margin: number) => {
    onMatchThresholdChange(threshold);
    onMatchMarginChange(margin);
    setThresholdInput(String(threshold));
    setMarginInput(String(margin));
    setCalibrateDialogOpen(false);
  };

  return (
    <SettingsSection title="Category auto-classification">
      <Tooltip title={embeddingsReady ? '' : 'Set up an embeddings model below first.'}>
        <span>
          <FormControlLabel
            sx={{ display: 'block', mb: 1.5 }}
            control={
              <Switch
                checked={autoClassifyChecked}
                disabled={!embeddingsReady}
                onChange={(e) => onAutoClassifyEnabledChange(e.target.checked)}
                inputProps={{ 'aria-label': 'Enable auto-classification' }}
              />
            }
            label="Auto-classify chats into categories"
          />
        </span>
      </Tooltip>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 2 }}>
        <ToggleButtonGroup
          value={embeddingsProvider}
          exclusive
          size="small"
          onChange={(_e, value: EmbeddingsProvider | null) => {
            if (value) guardedSwitch({ kind: 'provider', value });
          }}
        >
          <ToggleButton value="local">Local</ToggleButton>
          <Tooltip title={apiDisabledReason}>
            <span>
              <ToggleButton value="api" disabled={apiType === 'anthropic'}>
                API
              </ToggleButton>
            </span>
          </Tooltip>
        </ToggleButtonGroup>
        <InfoTooltip title="Local: runs entirely on this device, no chat connection needed — works the same regardless of API type. API: reuses this connection's endpoint/key — requires the server to actually expose an embeddings-capable model." />
      </Box>

      {rebuildPendingCount > 0 && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 2 }} data-testid="centroid-rebuild-indicator">
          <CircularProgress size={14} />
          <Typography variant="caption" color="text.secondary">
            Re-indexing {rebuildPendingCount} categor{rebuildPendingCount === 1 ? 'y' : 'ies'}…
          </Typography>
        </Box>
      )}

      {embeddingsProvider === 'local' ? (
        <Box>
          <FormControl fullWidth size="small" sx={{ mb: 1 }}>
            <InputLabel id="local-embeddings-model-label">Local model</InputLabel>
            <Select
              labelId="local-embeddings-model-label"
              label="Local model"
              value={localEmbeddingsModelId}
              onChange={(e) => guardedSwitch({ kind: 'local-model', value: e.target.value })}
              inputProps={{ 'aria-label': 'Local model' }}
            >
              {models.map((m) => (
                <MenuItem key={m.id} value={m.id}>
                  {m.label} — ~{m.approxSizeMb} MB, {m.languageNote}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <Button
              variant={selected?.downloaded ? 'contained' : 'outlined'}
              color={selected?.downloaded ? 'success' : 'primary'}
              size="small"
              disabled={downloading || deleting}
              onClick={handleDownload}
              startIcon={downloading ? <CircularProgress size={14} /> : undefined}
            >
              {downloading ? 'Downloading…' : selected?.downloaded ? 'Downloaded' : 'Download'}
            </Button>
            {selected?.downloaded && (
              <Button
                variant="text"
                color="error"
                size="small"
                disabled={deleting || downloading}
                onClick={handleDelete}
                startIcon={deleting ? <CircularProgress size={14} /> : undefined}
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </Button>
            )}
          </Box>
          {downloading && progress && (
            <Box sx={{ mt: 1 }}>
              <LinearProgress variant="determinate" value={(progress.loaded / progress.total) * 100} />
              <Typography variant="caption" color="text.secondary">
                {Math.round(progress.loaded / 1_000_000)} MB / {Math.round(progress.total / 1_000_000)} MB
              </Typography>
            </Box>
          )}
        </Box>
      ) : (
        <TextField
          fullWidth
          label="Embeddings model"
          id="api-embeddings-model"
          placeholder="e.g. text-embedding-3-small"
          value={localApiEmbeddingsModel}
          onChange={(e) => onApiEmbeddingsModelChange(e.target.value)}
          onBlur={onApiEmbeddingsModelBlur}
          variant="outlined"
          size="small"
        />
      )}

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 2 }}>
        <TextField
          fullWidth
          label="Match confidence threshold"
          value={thresholdInput}
          onChange={(e) => handleThresholdInput(e.target.value)}
          inputProps={{ inputMode: 'decimal', 'aria-label': 'Match confidence threshold' }}
          size="small"
        />
        <InfoTooltip title={`0–1, higher = stricter matching. Default ${EMBEDDING_MATCH_FLOOR}.`} />
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 2 }}>
        <TextField
          fullWidth
          label="Auto-classify match margin"
          value={marginInput}
          onChange={(e) => handleMarginInput(e.target.value)}
          inputProps={{ inputMode: 'decimal', 'aria-label': 'Auto-classify match margin' }}
          size="small"
        />
        <InfoTooltip title={`How much better the best-matching category must score than the runner-up before a session is auto-assigned. Lower = more sessions get classified, at higher risk of a wrong pick between two similar categories. Default ${EMBEDDING_MATCH_MARGIN}.`} />
      </Box>

      <Box sx={{ mt: 1.5 }}>
        <Tooltip title={calibrationDisabledReason}>
          <span>
            <Button
              variant="outlined"
              size="small"
              disabled={calibrationDisabled}
              onClick={handleCalibrate}
              data-testid="calibrate-match-button"
            >
              Calibration
            </Button>
          </span>
        </Tooltip>
      </Box>

      <CalibrateMatchDialog
        open={calibrateDialogOpen}
        onClose={() => setCalibrateDialogOpen(false)}
        running={calibrating}
        outcome={calibrationOutcome}
        currentThreshold={matchThreshold}
        currentMargin={matchMargin}
        onApply={handleApplyCalibration}
      />

      <SwitchEmbeddingsModelDialog
        open={pendingSwitch !== null}
        onClose={() => setPendingSwitch(null)}
        onConfirm={() => {
          if (pendingSwitch) commitSwitch(pendingSwitch);
          setPendingSwitch(null);
        }}
        affectedSessionCount={activeCategorySessionCount}
      />
    </SettingsSection>
  );
};

export default EmbeddingsSettingsSection;

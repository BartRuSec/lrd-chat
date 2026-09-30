import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  FormControl,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import type { ApiType, EmbeddingsProvider, LocalEmbeddingModelStatus } from '../../types';
import * as db from '../../db/client';
import { useSettingsStore } from '../../stores/settingsStore';
import SettingsSection from '../atoms/SettingsSection';

interface EmbeddingsSettingsSectionProps {
  embeddingsProvider: EmbeddingsProvider;
  onEmbeddingsProviderChange: (provider: EmbeddingsProvider) => void;
  apiType: ApiType;
  localEmbeddingsModelId: string;
  onLocalEmbeddingsModelIdChange: (modelId: string) => void;
  localApiEmbeddingsModel: string;
  onApiEmbeddingsModelChange: (value: string) => void;
  onApiEmbeddingsModelBlur: () => void;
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
}) => {
  const [models, setModels] = useState<LocalEmbeddingModelStatus[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);

  const refreshModels = () => {
    db.listLocalEmbeddingModels()
      .then(setModels)
      .catch((e) => console.error('Failed to list local embedding models:', e));
  };

  useEffect(() => {
    refreshModels();
  }, []);

  useEffect(() => {
    return db.onEmbedDownloadProgress((p) => {
      if (p.modelId !== localEmbeddingsModelId) return;
      if (p.status === 'progress' && p.loaded !== undefined && p.total !== undefined) {
        setProgress({ loaded: p.loaded, total: p.total });
      }
    });
  }, [localEmbeddingsModelId]);

  const selected = models.find((m) => m.id === localEmbeddingsModelId);

  const handleDownload = () => {
    setDownloading(true);
    setProgress(null);
    db.downloadLocalEmbeddingModel(localEmbeddingsModelId)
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
    db.deleteLocalEmbeddingModel(localEmbeddingsModelId)
      .then(() => {
        refreshModels();
        return useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
      })
      .catch((e) => console.error('Failed to delete embedding model:', e))
      .finally(() => setDeleting(false));
  };

  const apiDisabledReason = apiType === 'anthropic' ? 'Requires an OpenAI-compatible connection — Anthropic has no embeddings API.' : '';

  return (
    <SettingsSection title="Category auto-classification">
      <ToggleButtonGroup
        value={embeddingsProvider}
        exclusive
        size="small"
        onChange={(_e, value: EmbeddingsProvider | null) => {
          if (value) onEmbeddingsProviderChange(value);
        }}
        sx={{ mb: 2 }}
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

      {embeddingsProvider === 'local' ? (
        <Box>
          <FormControl fullWidth size="small" sx={{ mb: 1 }}>
            <InputLabel id="local-embeddings-model-label">Local model</InputLabel>
            <Select
              labelId="local-embeddings-model-label"
              label="Local model"
              value={localEmbeddingsModelId}
              onChange={(e) => onLocalEmbeddingsModelIdChange(e.target.value)}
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
              variant="outlined"
              size="small"
              disabled={downloading || deleting || selected?.downloaded}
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
            <Chip
              size="small"
              label={selected?.downloaded ? 'Downloaded' : 'Not downloaded'}
              color={selected?.downloaded ? 'success' : 'default'}
            />
          </Box>
          {downloading && progress && (
            <Box sx={{ mt: 1 }}>
              <LinearProgress variant="determinate" value={(progress.loaded / progress.total) * 100} />
              <Typography variant="caption" color="text.secondary">
                {Math.round(progress.loaded / 1_000_000)} MB / {Math.round(progress.total / 1_000_000)} MB
              </Typography>
            </Box>
          )}
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
            Runs entirely on this device — no chat connection needed, works the same regardless of API type.
          </Typography>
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
          helperText="Reuses this connection's endpoint/key — requires the server to actually expose an embeddings-capable model."
        />
      )}
    </SettingsSection>
  );
};

export default EmbeddingsSettingsSection;

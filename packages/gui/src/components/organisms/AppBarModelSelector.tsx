import React, { useState } from 'react';
import {
  Autocomplete,
  Chip,
  Box,
  CircularProgress,
  IconButton,
  TextField,
  Typography,
} from '@mui/material';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import RefreshIcon from '@mui/icons-material/Refresh';
import { useConnectionStore } from '../../stores/connectionStore';
import { useBackendSettings } from '../../hooks/useBackendSettings';
import { useUiStore } from '../../stores/uiStore';
import type { Model } from '../../types';
import ConnectionHint from '../molecules/ConnectionHint';
import CustomModelField from '../molecules/CustomModelField';

type ModelOption = { kind: 'model'; model: Model };
type CustomOption = { kind: 'custom'; name?: string };
type ModelSelectorOption = ModelOption | CustomOption;

const CUSTOM_LABEL = '＋ Enter custom model…';

const AppBarModelSelector: React.FC = () => {
  const [isSwitching, setIsSwitching] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customModel, setCustomModel] = useState('');

  const switchModel = useConnectionStore((s) => s.switchModel);
  const selectedModel = useBackendSettings().settings?.selectedModel ?? '';
  const models = useConnectionStore((s) => s.models);
  const connectionStatus = useConnectionStore((s) => s.connectionStatus);
  const checkBackendConnection = useConnectionStore((s) => s.checkBackendConnection);
  const openSettings = useUiStore((s) => s.openSettings);

  const selectedModelObj = models.find(
    (m) => m.id === selectedModel || m.name === selectedModel,
  );

  const customOption: CustomOption =
    selectedModel && !selectedModelObj
      ? { kind: 'custom', name: selectedModel }
      : customOpen && customModel
        ? { kind: 'custom', name: customModel }
        : { kind: 'custom' };

  const options: ModelSelectorOption[] = [
    ...models.map((m) => ({ kind: 'model' as const, model: m })),
    customOption,
  ];

  const value: ModelSelectorOption = selectedModelObj
    ? { kind: 'model', model: selectedModelObj }
    : customOption;

  const getOptionLabel = (o: ModelSelectorOption) =>
    o.kind === 'model' ? o.model.name : o.name || CUSTOM_LABEL;

  const handleSwitch = (modelId: string) => {
    setIsSwitching(true);
    Promise.resolve()
      .then(() => switchModel(modelId))
      .then(
        () => {},
        (error: unknown) => {
          useUiStore.getState().showToast({
            severity: 'error',
            message: error instanceof Error ? error.message : 'Failed to switch model',
          });
        },
      )
      .finally(() => {
        setIsSwitching(false);
        setCustomOpen(false);
      });
  };

  const handleRefresh = () => {
    if (connectionStatus !== 'connected' || isSwitching) return;
    setRefreshing(true);
    void Promise.resolve(checkBackendConnection()).finally(() =>
      setRefreshing(false),
    );
  };

  const loadCustom = () => {
    const name = customModel.trim();
    if (!name) return;
    handleSwitch(name);
  };

  const isDisabled =
    connectionStatus !== 'connected' ||
    isSwitching ||
    models.length === 0 ||
    customOpen;

  const noOptionsText =
    connectionStatus === 'connecting'
      ? 'Connecting…'
      : connectionStatus === 'disconnected'
        ? 'Not connected'
        : 'No models loaded';

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
      {/* Not-connected hint with shortcuts */}
      {connectionStatus === 'disconnected' && (
        <ConnectionHint
          onOpenSettings={openSettings}
          onRetry={() => void checkBackendConnection()}
        />
      )}

      {/* Connecting indicator */}
      {connectionStatus === 'connecting' && (
        <CircularProgress size={14} sx={{ mr: 0.5 }} />
      )}

      {/* Refresh button — re-fetch the available models list */}
      <IconButton
        size="small"
        color="inherit"
        onClick={handleRefresh}
        disabled={connectionStatus !== 'connected' || isSwitching}
        aria-label="Refresh models"
        title="Refresh model list"
        sx={{ mr: 0.5 }}>
        {refreshing ? <CircularProgress size={14} /> : <RefreshIcon fontSize="small" />}
      </IconButton>

        <Box sx={{ width: { xs: 168, sm: 240 }, flexShrink: 0, display: 'flex', alignItems: 'center' }}>
        <Autocomplete
          size="small"
          disabled={isDisabled}
          value={value}
          getOptionLabel={getOptionLabel}
          // Without this, MUI keys each option by getOptionLabel(option) —
          // the bare "custom" placeholder's label can coincide with a real
          // model's label (see getOptionLabel), which collided React keys
          // and let the placeholder spuriously pass the search filter.
          getOptionKey={(o) => (o.kind === 'model' ? `model:${o.model.id}` : 'custom')}
          options={options}
          onChange={(_event, newValue) => {
            if (!newValue) return;
            if (newValue.kind === 'model') {
              if (newValue.model.id === selectedModel) return; // no-op
              handleSwitch(newValue.model.id);
            } else {
              setCustomOpen(true);
              setCustomModel(selectedModel || '');
            }
          }}
          isOptionEqualToValue={(a, b) => {
            if (a.kind !== b.kind) return false;
            if (a.kind === 'model') {
              return (a as ModelOption).model.id === (b as ModelOption).model.id;
            }
            return (a as CustomOption).name === (b as CustomOption).name;
          }}
          popupIcon={<ArrowDropDownIcon />}
          renderInput={(params) => (
            <TextField
              {...params}
               placeholder="Select model"
              InputProps={{
                ...params.InputProps,
                sx: { fontSize: '0.8rem' },
                endAdornment: (
                  <>
                    {isSwitching && (
                      <CircularProgress size={16} sx={{ mr: 0.5 }} />
                    )}
                    {params.InputProps.endAdornment}
                  </>
                ),
              }}
              slotProps={{
                inputLabel: { shrink: true },
                htmlInput: {
                  ...params.inputProps,
                  'aria-label': 'Select model',
                },
              }}
              sx={{
                '& .MuiOutlinedInput-root': { minHeight: 30, height: 30 },
                '& .MuiAutocomplete-input': { padding: '2px 8px' },
              }}
            />
          )}
          renderOption={(props, option) => {
            if (option.kind === 'model') {
              const isActive = option.model.id === selectedModel;
              return (
                <Box
                  component="li"
                  {...props}
                  sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
                  <Typography
                    noWrap
                    title={option.model.name}
                    sx={{ flexGrow: 1, fontSize: '0.85rem' }}>
                    {option.model.name}
                  </Typography>
                  {option.model.ownedBy && (
                    <Chip
                      label={option.model.ownedBy}
                      size="small"
                      sx={{ ml: 1, fontSize: '0.65rem', height: 16 }}
                    />
                  )}
                  {isActive && (
                    <Chip
                      label="Active"
                      size="small"
                      color="primary"
                      sx={{ ml: 0.5, fontSize: '0.65rem', height: 16 }}
                    />
                  )}
                </Box>
              );
            }
            const isActiveCustom = option.name === selectedModel;
            return (
              <Box
                component="li"
                {...props}
                sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1 }}>
                <Typography
                  noWrap
                  title={option.name || CUSTOM_LABEL}
                  sx={{ flexGrow: 1, fontSize: '0.85rem' }}>
                  {option.name || CUSTOM_LABEL}
                </Typography>
                {option.name && isActiveCustom && (
                  <Chip
                    label="Active"
                    size="small"
                    color="primary"
                    sx={{ ml: 0.5, fontSize: '0.65rem', height: 16 }}
                  />
                )}
              </Box>
            );
          }}
          noOptionsText={noOptionsText}
          slotProps={{
            listbox: {
              sx: customOpen
                ? { display: 'none' }
                : { maxHeight: '250px', overflowY: 'auto' },
            },
            popper: {
              // Overrides MUI's inline anchor-width style (a `sx` alone loses
              // that specificity fight) so long "provider + model name"
              // options aren't clipped to the closed input's 168/240px width.
              style: { width: 'fit-content' },
              sx: { minWidth: 320, maxWidth: 480 },
            },
          }}
          sx={{ width: '100%' }}
        />

        {customOpen && (
          <CustomModelField
            value={customModel}
            onChange={setCustomModel}
            onLoad={loadCustom}
            onCancel={() => {
              setCustomOpen(false);
              setCustomModel('');
            }}
          />
        )}
      </Box>
    </Box>
  );
};

export default AppBarModelSelector;

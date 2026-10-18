import React, { useState } from 'react';
import { Box, Button, TextField, Typography, Slider } from '@mui/material';
import SettingsSection from '../atoms/SettingsSection';
import InfoTooltip from '../atoms/InfoTooltip';
import SystemPromptDialog from './SystemPromptDialog';

interface GenerationSettingsSectionProps {
  localSystemPrompt: string;
  onSaveSystemPrompt: (value: string) => void;
  temperature: number;
  onTemperatureChange: (value: number) => void;
  localMaxTokens: string;
  onMaxTokensChange: (value: string) => void;
  maxTokensError: boolean;
  localContextTokens: string;
  onContextTokensChange: (value: string) => void;
  /** === SettingsPanel.handleSaveOnBlur (for maxTokens + contextTokens). */
  onBlur: () => void;
}

/**
 * The "Generation" settings card (system prompt, temperature, max tokens,
 * context tokens). Purely controlled — the blur-autosave state and the
 * all-or-nothing `handleSaveOnBlur` stay in `SettingsPanel`. The system
 * prompt itself is edited in its own dialog (`SystemPromptDialog`), whose
 * Save writes straight to the store via `onSaveSystemPrompt` — it does not
 * go through `handleSaveOnBlur`.
 */
const GenerationSettingsSection: React.FC<GenerationSettingsSectionProps> = ({
  localSystemPrompt,
  onSaveSystemPrompt,
  temperature,
  onTemperatureChange,
  localMaxTokens,
  onMaxTokensChange,
  maxTokensError,
  localContextTokens,
  onContextTokensChange,
  onBlur,
}) => {
  const [promptDialogOpen, setPromptDialogOpen] = useState(false);

  return (
    <SettingsSection title="Generation">
      <Button variant="outlined" onClick={() => setPromptDialogOpen(true)} sx={{ mb: 2 }}>
        Edit System Prompt
      </Button>

      <SystemPromptDialog
        open={promptDialogOpen}
        onClose={() => setPromptDialogOpen(false)}
        value={localSystemPrompt}
        onSave={onSaveSystemPrompt}
      />

      <Typography variant="body2" sx={{ mb: 0.5, color: 'text.secondary' }}>
        Temperature: {temperature}
      </Typography>
      <Slider
        value={temperature}
        onChange={(_, value) => onTemperatureChange(value as number)}
        min={0}
        max={1}
        step={0.1}
        marks
        valueLabelDisplay="auto"
        sx={{ mb: 2 }}
      />

      <TextField
        fullWidth
        label="Max Tokens"
        id="max-tokens"
        value={localMaxTokens}
        onChange={(e) => onMaxTokensChange(e.target.value)}
        onBlur={() => onBlur()}
        variant="outlined"
        size="small"
        inputProps={{ inputMode: 'numeric' }}
        sx={{ mb: 2 }}
        error={maxTokensError}
        helperText={maxTokensError ? 'Enter a whole number of 1 or more' : undefined}
      />

      <Box sx={{ display: 'flex', alignItems: 'flex-start', mb: 2 }}>
        <TextField
          fullWidth
          label="Context Window (tokens)"
          id="context-tokens"
          value={localContextTokens}
          onChange={(e) => onContextTokensChange(e.target.value)}
          onBlur={() => onBlur()}
          variant="outlined"
          size="small"
          inputProps={{ inputMode: 'numeric' }}
        />
        <Box sx={{ height: 40, display: 'flex', alignItems: 'center' }}>
          <InfoTooltip title="The model's context size. The backend does not report it, so set it here to avoid wasting context." />
        </Box>
      </Box>
    </SettingsSection>
  );
};

export default GenerationSettingsSection;

import React from 'react';
import { TextField, Typography, Slider } from '@mui/material';
import SettingsSection from '../atoms/SettingsSection';

interface GenerationSettingsSectionProps {
  localSystemPrompt: string;
  onSystemPromptChange: (value: string) => void;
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
 * all-or-nothing `handleSaveOnBlur` stay in `SettingsPanel`.
 */
const GenerationSettingsSection: React.FC<GenerationSettingsSectionProps> = ({
  localSystemPrompt,
  onSystemPromptChange,
  temperature,
  onTemperatureChange,
  localMaxTokens,
  onMaxTokensChange,
  maxTokensError,
  localContextTokens,
  onContextTokensChange,
  onBlur,
}) => (
  <SettingsSection title="Generation">
    <TextField
      fullWidth
      label="System Prompt"
      value={localSystemPrompt}
      onChange={(e) => onSystemPromptChange(e.target.value)}
      onBlur={() => onBlur()}
      variant="outlined"
      size="small"
      multiline
      minRows={3}
      maxRows={6}
      sx={{ mb: 2 }}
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
      sx={{ mb: 2 }}
      helperText="The model's context size. The backend does not report it, so set it here to avoid wasting context."
    />
  </SettingsSection>
);

export default GenerationSettingsSection;

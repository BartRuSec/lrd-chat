import React from 'react';
import { FormControl, InputLabel, MenuItem, Select } from '@mui/material';
import type { ThemeSkin } from '../../types';
import { THEME_SKIN_LABELS, THEME_SKINS } from '../../theme';
import SettingsSection from '../atoms/SettingsSection';

interface AppearanceSettingsSectionProps {
  themeSkin: ThemeSkin;
  onThemeSkinChange: (skin: ThemeSkin) => void;
}

/** The "Appearance" settings card (color skin). Purely controlled. */
const AppearanceSettingsSection: React.FC<AppearanceSettingsSectionProps> = ({
  themeSkin,
  onThemeSkinChange,
}) => (
  <SettingsSection title="Appearance">
    <FormControl fullWidth size="small" sx={{ mb: 2 }}>
      <InputLabel id="theme-skin-label">Color skin</InputLabel>
      <Select
        labelId="theme-skin-label"
        id="theme-skin"
        value={themeSkin}
        label="Color skin"
        onChange={(event) => onThemeSkinChange(event.target.value as ThemeSkin)}
        inputProps={{ 'aria-label': 'Color skin' }}
      >
        {THEME_SKINS.map((skin) => (
          <MenuItem key={skin} value={skin}>{THEME_SKIN_LABELS[skin]}</MenuItem>
        ))}
      </Select>
    </FormControl>
  </SettingsSection>
);

export default AppearanceSettingsSection;

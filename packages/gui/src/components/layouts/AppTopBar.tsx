import React from 'react';
import { AppBar, Toolbar, Box, IconButton, Tooltip } from '@mui/material';
import MenuIcon from '@mui/icons-material/Menu';
import SettingsIcon from '@mui/icons-material/Settings';
import LightModeIcon from '@mui/icons-material/LightMode';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import { useUiStore } from '../../stores/uiStore';
import AppBarModelSelector from '../organisms/AppBarModelSelector';

const APPBAR_HEIGHT = 36;

/**
 * The app's top bar: mobile menu toggle, the model selector
 * (organisms/AppBarModelSelector), the theme toggle and the settings gear.
 * The mobile menu button uses a responsive media-query display
 * (xs: inline, sm: hidden) — NOT an isMobile conditional (byte-for-byte
 * behavior preserved from the pre-refactor App bar).
 */
const AppTopBar: React.FC<{ onSwitchError: (error: string) => void }> = ({ onSwitchError }) => {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const openSettings = useUiStore((s) => s.openSettings);
  const closeSettings = useUiStore((s) => s.closeSettings);
  const themeMode = useUiStore((s) => s.theme.mode);
  const setThemeMode = useUiStore((s) => s.setThemeMode);

  return (
    <AppBar
      position="static"
      color="default"
      sx={{
        height: `${APPBAR_HEIGHT}px`,
        boxShadow: 'none',
        borderBottom: 1,
        borderColor: 'divider',
        flexShrink: 0,
      }}
    >
      <Toolbar
        sx={{
          height: `${APPBAR_HEIGHT}px`,
          minHeight: `${APPBAR_HEIGHT}px !important`,
          px: { xs: 1, sm: 1.5 },
          gap: 0.5,
        }}
      >
        <IconButton
          color="inherit"
          edge="start"
          onClick={toggleSidebar}
          aria-label="Open chats"
          sx={{ display: { xs: 'inline-flex', sm: 'none' } }}
        >
          <MenuIcon fontSize="small" />
        </IconButton>
        <Box sx={{ flexGrow: 1 }} />
        <AppBarModelSelector onSwitchError={onSwitchError} />
        <Tooltip title={themeMode === 'dark' ? 'Switch to white mode' : 'Switch to dark mode'}>
          <IconButton
            color="inherit"
            aria-label={themeMode === 'dark' ? 'Switch to white mode' : 'Switch to dark mode'}
            onClick={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
          >
            {themeMode === 'dark' ? <LightModeIcon fontSize="small" /> : <DarkModeIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
        <IconButton
          color={settingsOpen ? 'primary' : 'inherit'}
          aria-label="Settings"
          onClick={() => (settingsOpen ? closeSettings() : openSettings())}
        >
          <SettingsIcon fontSize="small" />
        </IconButton>
      </Toolbar>
    </AppBar>
  );
};

export default AppTopBar;

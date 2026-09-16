import React, { useEffect, useState } from 'react';
import { Box, AppBar, Toolbar, IconButton, Paper, useTheme, useMediaQuery, Snackbar, Alert, Tooltip } from '@mui/material';
import MenuIcon from '@mui/icons-material/Menu';
import SettingsIcon from '@mui/icons-material/Settings';
import LightModeIcon from '@mui/icons-material/LightMode';
import DarkModeIcon from '@mui/icons-material/DarkMode';
import Sidebar from './components/Sidebar';
import ChatWindow from './components/ChatWindow';
import SettingsPanel from './components/SettingsPanel';
import { useUiStore } from './stores/uiStore';
import { useSessionStore } from './stores/sessionStore';
import { useChatStore } from './stores/chatStore';
import { useSettingsStore } from './stores/settingsStore';
import { useAutoResolveIndicators } from './hooks/useAutoResolveIndicators';
import AppBarModelSelector from './components/AppBarModelSelector';

const APP_ICON_URL = new URL('../../electron/build/icons/icon.png', import.meta.url).href;

const DRAWER_WIDTH = 248;
const SETTINGS_WIDTH = 336;
const APPBAR_HEIGHT = 36;

const App: React.FC = () => {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const openSettings = useUiStore((s) => s.openSettings);
  const closeSettings = useUiStore((s) => s.closeSettings);
  const themeMode = useUiStore((s) => s.theme.mode);
  const setThemeMode = useUiStore((s) => s.setThemeMode);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const loadSessions = useSessionStore((s) => s.loadSessions);
  const loadMessages = useChatStore((s) => s.loadMessages);
  const muiTheme = useTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down('sm'));
  const [sendError, setSendError] = useState<string | null>(null);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);

  // Global 5-min TTL backstop for pendingResponses + background toast (D-8).
  useAutoResolveIndicators();

  const apiEndpoint = useSettingsStore((s) => s.apiEndpoint);
  const apiKey = useSettingsStore((s) => s.apiKey);
  const apiType = useSettingsStore((s) => s.apiType);

  // Restore the encrypted-at-rest API key into memory once at startup. The
  // connectivity effect below re-runs automatically once apiKey lands.
  useEffect(() => {
    void useSettingsStore.getState().loadStoredApiKey();
  }, []);

  // Auto-attempt connection check on mount and whenever the saved
  // endpoint/apiKey/apiType changes (covers startup, post-save, endpoint
  // switch, and API-type switch).
  useEffect(() => {
    void useSettingsStore.getState().checkBackendConnection();
  }, [apiEndpoint, apiKey, apiType]);

  useEffect(() => {
    // Chain startup recovery onto the load — sessions must be present before
    // recoverInterruptedGenerations() inspects their last messages (D-7).
    loadSessions().then(() => useSessionStore.getState().recoverInterruptedGenerations());
  }, [loadSessions]);
  useEffect(() => {
    // Clear previous session's transient display state before loading the new session.
    // streamingText from the previous session would otherwise bleed into the new window.
    useChatStore.setState({ streamingText: '', isThinking: false, isLoading: false });
    if (activeSessionId) {
      loadMessages(activeSessionId);
    } else {
      useChatStore.setState({ messages: [] });
    }
  }, [activeSessionId, loadMessages]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'row', height: '100vh', width: '100vw', overflow: 'hidden', position: 'relative' }}>
      {/* Left: session-list column — full height, top-left. FIRST child of root. */}
      <Box
        sx={{
          width: DRAWER_WIDTH,
          flexShrink: 0,
          borderRight: 1,
          borderColor: 'divider',
          backgroundColor: 'background.paper',
          display: isMobile ? (sidebarOpen ? 'block' : 'none') : 'block',
        }}
      >
        <Sidebar />
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, overflow: 'hidden' }}>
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
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 0.75,
                flexShrink: 0,
              }}
            >
              <Box
                component="img"
                src={APP_ICON_URL}
                alt="LRD Chat logo"
                sx={{ width: { xs: 20, sm: 22 }, height: { xs: 20, sm: 22 }, objectFit: 'contain' }}
              />
            </Box>
            <Box sx={{ flexGrow: 1 }} />
            <AppBarModelSelector onSwitchError={setModelLoadError} />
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
        <Box sx={{ display: 'flex', flexGrow: 1, overflow: 'hidden', position: 'relative' }}>
          <Box sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <Paper sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 0 }}>
              <ChatWindow onSendError={setSendError} onModelLoadError={setModelLoadError} />
            </Paper>
          </Box>
          {settingsOpen && (
            <Box
              component="aside"
              aria-label="Settings panel"
              sx={{
                width: { xs: '100%', sm: SETTINGS_WIDTH },
                flexShrink: 0,
                borderLeft: 1,
                borderColor: 'divider',
                backgroundColor: 'background.paper',
                overflow: 'hidden',
                position: { xs: 'absolute', sm: 'relative' },
                inset: { xs: 0, sm: 'auto' },
                zIndex: 2,
              }}
            >
              <SettingsPanel />
            </Box>
          )}
        </Box>
      </Box>
      <Snackbar open={!!sendError} autoHideDuration={6000} onClose={() => setSendError(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="error" onClose={() => setSendError(null)} sx={{ width: '100%' }}>{sendError}</Alert>
      </Snackbar>
      {/* Model loading error Snackbar */}
      <Snackbar open={!!modelLoadError} autoHideDuration={8000} onClose={() => setModelLoadError(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="error" onClose={() => setModelLoadError(null)} sx={{ width: '100%' }}>
          {modelLoadError}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default App;

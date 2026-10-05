import React, { useEffect } from 'react';
import { Box, Paper, useTheme, useMediaQuery } from '@mui/material';
import Sidebar from './components/organisms/Sidebar';
import ChatWindow from './components/organisms/ChatWindow';
import SettingsPanel from './components/organisms/SettingsPanel';
import ToastHost from './components/organisms/ToastHost';
import AppTopBar from './components/layouts/AppTopBar';
import SidebarResizeHandle from './components/atoms/SidebarResizeHandle';
import { useUiStore, DEFAULT_SIDEBAR_WIDTH } from './stores/uiStore';
import { useSessionStore } from './stores/sessionStore';
import { useChatStore } from './stores/chatStore';
import { useSettingsStore } from './stores/settingsStore';
import { useCategoryStore } from './stores/categoryStore';
import { useAutoResolveIndicators } from './hooks/useAutoResolveIndicators';
import { useStreamEvents } from './hooks/useStreamEvents';

const COLLAPSED_DRAWER_WIDTH = 48;
const SETTINGS_WIDTH = 336;

const App: React.FC = () => {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const loadSessions = useSessionStore((s) => s.loadSessions);
  const loadMessages = useChatStore((s) => s.loadMessages);
  const muiTheme = useTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down('sm'));
  // Global 5-min TTL backstop for pendingResponses + background toast (D-8).
  useAutoResolveIndicators();
  // The app's single AI-stream subscription — mounted once, for every session.
  useStreamEvents();

  const apiEndpoint = useSettingsStore((s) => s.apiEndpoint);
  const apiKey = useSettingsStore((s) => s.apiKey);
  const apiType = useSettingsStore((s) => s.apiType);
  const settingsLoaded = useSettingsStore((s) => s.settingsLoaded);

  // Load the full settings (including the decrypted API key) from the main
  // process once at startup. The connectivity effect below re-runs
  // automatically once the settings land.
  useEffect(() => {
    void useSettingsStore.getState().loadSettings();
  }, []);

  // A model downloaded in a previous session is still on disk — re-check on
  // every launch rather than trusting stale persisted state (there is none;
  // this is live device state, deliberately not persisted).
  useEffect(() => {
    void useSettingsStore.getState().refreshLocalEmbeddingsReadiness();
  }, []);

  // Auto-attempt connection check on mount and whenever the saved
  // endpoint/apiKey/apiType changes (covers startup, post-save, endpoint
  // switch, and API-type switch). Gated on settingsLoaded so this doesn't
  // fire once with no key (spurious 401 against a backend that requires auth)
  // before loadSettings() has restored the settings.
  useEffect(() => {
    if (!settingsLoaded) return;
    void useSettingsStore.getState().checkBackendConnection();
  }, [apiEndpoint, apiKey, apiType, settingsLoaded]);

  useEffect(() => {
    // Chain startup recovery onto the load — sessions must be present before
    // recoverInterruptedGenerations() inspects their last messages (D-7).
    loadSessions().then(() => useSessionStore.getState().recoverInterruptedGenerations());
  }, [loadSessions]);
  useEffect(() => {
    // Categories are independent of session recovery — load in parallel,
    // NOT chained (a category load failure must not delay recovery).
    void useCategoryStore.getState().loadCategories();
  }, []);
  useEffect(() => {
    // Per-session turns live in `chatStore.turns`, so switching sessions no
    // longer needs a transient-state reset here — the new session simply has
    // no turn, or has its own still running in the background.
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
        data-testid="sidebar-column"
        sx={{
          width: isMobile ? DEFAULT_SIDEBAR_WIDTH : (sidebarOpen ? sidebarWidth : COLLAPSED_DRAWER_WIDTH),
          flexShrink: 0,
          borderRight: 1,
          borderColor: 'divider',
          backgroundColor: 'background.paper',
          display: isMobile ? (sidebarOpen ? 'block' : 'none') : 'block',
          position: 'relative',
        }}
      >
        <Sidebar />
        {sidebarOpen && !isMobile && (
          <SidebarResizeHandle currentWidth={sidebarWidth} onWidthChange={setSidebarWidth} />
        )}
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, overflow: 'hidden' }}>
        <AppTopBar />
        <Box sx={{ display: 'flex', flexGrow: 1, overflow: 'hidden', position: 'relative' }}>
          <Box sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <Paper sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: 0 }}>
              <ChatWindow />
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
      <ToastHost />
    </Box>
  );
};

export default App;

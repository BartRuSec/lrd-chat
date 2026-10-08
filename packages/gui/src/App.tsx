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
import { useAutoResolveIndicators } from './hooks/useAutoResolveIndicators';
import { useStreamEvents } from './hooks/useStreamEvents';
import { useSessionList } from './hooks/useSessions';
import { isNewChatName } from './utils/naming';
import { eventsChannel } from './utils/eventsChannel';

const COLLAPSED_DRAWER_WIDTH = 48;
const SETTINGS_WIDTH = 336;

const App: React.FC = () => {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  // Data-only list (no chatStore generation subscription — App must not
  // re-render on every stream event). Drives the two reconciliation effects
  // below; Sidebar owns the full interactive `useSessions()`.
  const { sessions, isLoading } = useSessionList();
  const loadMessages = useChatStore((s) => s.loadMessages);
  const muiTheme = useTheme();
  const isMobile = useMediaQuery(muiTheme.breakpoints.down('sm'));
  // Global 5-min TTL backstop for pendingResponses + background toast (D-8).
  useAutoResolveIndicators();
  // The app's single AI-stream subscription — mounted once, for every session.
  useStreamEvents();

  // Recovery of a never-renamed "New Chat" lost across navigation/reload:
  // `pendingSessionId` is transient GUI state (not persisted), so once the
  // backend list is present, re-derive it if it's missing. Guarded so it only
  // fills a null pending and only picks a session that isn't already active
  // (a promoted/renamed session is no longer an unnamed "New Chat").
  useEffect(() => {
    if (isLoading) return;
    const ss = useSessionStore.getState();
    if (ss.pendingSessionId) return;
    const orphan = sessions.find((s) => isNewChatName(s.name) && s.id !== ss.activeSessionId);
    if (orphan) ss.setPendingSessionId(orphan.id);
  }, [sessions, isLoading]);

  // If the active session isn't in the backend list, it was deleted (possibly
  // in another window) — confirm via a fresh read before clearing, because a
  // just-created (deferred first-message) session may not be in the (stale)
  // list yet and must NOT be dropped.
  useEffect(() => {
    if (!activeSessionId) return;
    if (sessions.some((s) => s.id === activeSessionId)) return;
    let cancelled = false;
    void eventsChannel().getSession(activeSessionId).then((s) => {
      if (!cancelled && !s) useSessionStore.getState().switchSession(null);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, sessions]);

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

import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { ThemeProvider } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { createAppTheme } from './theme';
import ErrorBoundary from './components/layouts/ErrorBoundary';
import { useSessionStore } from './stores/sessionStore';
import { useChatStore } from './stores/chatStore';
import { useUiStore } from './stores/uiStore';
import { useDataChangedInvalidation } from './hooks/useDataChangedInvalidation';

// Expose stores on window for E2E test mocks to update Zustand state directly.
// The mock backend calls these store methods so that sidebar and
// chat window re-render when sessions are created or messages are streamed.
if (typeof window !== 'undefined') {
  const w = window as unknown as {
    _lrdChatSessionStore?: typeof useSessionStore;
    _lrdChatStore?: typeof useChatStore;
    _lrdChatUiStore?: typeof useUiStore;
  };
  w._lrdChatSessionStore = useSessionStore;
  w._lrdChatStore = useChatStore;
  // Notifications now live in uiStore, so specs drive them from here.
  w._lrdChatUiStore = useUiStore;
}

// Without this, dropping a file anywhere the app doesn't handle it itself
// makes Chromium navigate the whole window to the file:// URL.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/**
 * Backend-data freshness is PUSH-driven, not poll-driven: the main process
 * broadcasts `data:changed { domain, sessionId? }` after every write, and
 * this single root bridge (`useDataChangedInvalidation`) invalidates the
 * matching TanStack query so every window refetches from the one source of
 * truth. (Only the TanStack-backed domains — `sessions` now, `messages` in a
 * later phase — have a matching query; invalidating the plain-hook domains
 * is a harmless no-op.)
 */
const DataChangedBridge: React.FC = () => {
  useDataChangedInvalidation();
  return null;
};

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Freshness is announced by the push broadcast, never by staleness.
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      gcTime: 5 * 60 * 1000,
    },
  },
});

const Root: React.FC = () => {
  const theme = useUiStore((state) => state.theme);

  return (
    <React.StrictMode>
      <QueryClientProvider client={queryClient}>
        <DataChangedBridge />
        <BrowserRouter>
          <ErrorBoundary>
            <ThemeProvider theme={createAppTheme(theme.skin, theme.mode)}>
              <CssBaseline />
              <App />
            </ThemeProvider>
          </ErrorBoundary>
        </BrowserRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );
};

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(<Root />);
}

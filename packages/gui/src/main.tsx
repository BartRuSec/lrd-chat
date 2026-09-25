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
import App from './App';
import { createAppTheme } from './theme';
import ErrorBoundary from './components/layouts/ErrorBoundary';
import { useSessionStore } from './stores/sessionStore';
import { useChatStore } from './stores/chatStore';
import { useUiStore } from './stores/uiStore';

// Expose stores on window for E2E test mocks to update Zustand state directly.
// The mock `window.electron` calls these store methods so that sidebar and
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
// makes Chromium navigate the whole window to the file's file:// URL.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

const Root: React.FC = () => {
  const theme = useUiStore((state) => state.theme);

  return (
    <React.StrictMode>
      <BrowserRouter>
        <ErrorBoundary>
          <ThemeProvider theme={createAppTheme(theme.skin, theme.mode)}>
            <CssBaseline />
            <App />
          </ThemeProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </React.StrictMode>
  );
};

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(<Root />);
}

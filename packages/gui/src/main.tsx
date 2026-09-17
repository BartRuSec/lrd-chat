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
  (window as unknown as { _lrdChatSessionStore?: typeof useSessionStore; _lrdChatStore?: typeof useChatStore })._lrdChatSessionStore = useSessionStore;
  (window as unknown as { _lrdChatStore?: typeof useChatStore })._lrdChatStore = useChatStore;
}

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

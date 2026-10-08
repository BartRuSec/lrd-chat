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
import { QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import { createAppTheme } from './theme';
import ErrorBoundary from './components/layouts/ErrorBoundary';
import { useUiStore } from './stores/uiStore';
import { useDataChangedInvalidation } from './hooks/useDataChangedInvalidation';
import { queryClient } from './utils/queryClient';

// Without this, dropping a file anywhere the app doesn't handle it itself
// makes Chromium navigate the whole window to the file:// URL.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/**
 * Backend-data freshness is PUSH-driven, not poll-driven: the main process
 * broadcasts `data:changed { domain, sessionId? }` after every write, and
 * this single root bridge (`useDataChangedInvalidation`) invalidates the
 * matching TanStack query so every window refetches from the one source of
 * truth. (The TanStack-backed domains — `sessions` and `messages` — have a
 * matching query; invalidating the plain-hook domains is a harmless no-op.)
 */
const DataChangedBridge: React.FC = () => {
  useDataChangedInvalidation();
  return null;
};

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

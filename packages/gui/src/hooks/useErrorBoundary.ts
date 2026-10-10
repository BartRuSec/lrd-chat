import { useEffect } from 'react';
import { useUiStore } from '../stores/uiStore';
import { eventsChannel } from '../utils/eventsChannel';
import type { RendererLogEntry } from '../types';

/**
 * The app's last-resort renderer-error surfacing (F3.6). Catches the two kinds
 * of failure no component handles and that bubble up to the `window`: a thrown
 * `error` event and a rejected promise nobody catches. Each one is
 * (a) shown to the user through the single toast queue (no component-local
 * `Snackbar`), and (b) routed to the main process over `log:write` so it lands
 * in the rotating log file through the (redacting) main-process logger.
 *
 * Mounted once at the app root (App.tsx), for the app's entire lifetime. This
 * does NOT intercept React render errors — those are a component's concern (a
 * component-level error boundary); it only sees what reaches the `window` as an
 * unhandled error / unhandled promise rejection.
 */
export const useErrorBoundary = (): void => {
  useEffect(() => {
    if (typeof window === 'undefined') return; // non-browser safety (plan risk table)

    // Toast first (the user-visible signal), then fire-and-forget to main — a
    // failed log must never itself become an error the user sees.
    const report = (source: RendererLogEntry['source'], message: string, stack?: string): void => {
      useUiStore.getState().showToast({ severity: 'error', message: `Unexpected application error: ${message}` });
      const channel = eventsChannel();
      if (typeof channel.writeLog === 'function') {
        channel.writeLog({ source, message, stack } satisfies RendererLogEntry);
      }
    };

    const onError = (event: ErrorEvent): void => {
      report('window.onerror', event.message || 'Unknown error', event.error?.stack);
    };
    const onRejection = (event: PromiseRejectionEvent): void => {
      const reason = event.reason;
      const message = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Unhandled promise rejection';
      const stack = reason instanceof Error ? reason.stack : undefined;
      report('window.unhandledrejection', message, stack);
    };

    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);
};

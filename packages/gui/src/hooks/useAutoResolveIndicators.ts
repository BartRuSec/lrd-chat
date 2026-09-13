import { useEffect } from 'react';
import { autoResolveIndicators, useChatStore } from '../stores/chatStore';

const AUTO_RESOLVE_INTERVAL_MS = 30_000; // D-8 backstop interval

/**
 * Applies chatStore.autoResolveIndicators() (pure TTL check) on a 30 s
 * interval (D-8). Mounted once in App.tsx — the composition root, for the
 * app's entire lifetime.
 */
export const useAutoResolveIndicators = (): void => {
  useEffect(() => {
    if (typeof window === 'undefined') return; // non-browser safety (plan risk table)

    const apply = (): void => {
      const update = autoResolveIndicators(useChatStore.getState());
      if (Object.keys(update).length > 0) {
        useChatStore.setState(update);
      }
    };

    apply(); // immediate check on mount (covers throttled/occluded windows)
    const intervalId = setInterval(apply, AUTO_RESOLVE_INTERVAL_MS);
    return () => clearInterval(intervalId); // StrictMode double-mount safe: first interval is cleaned up
  }, []);
};
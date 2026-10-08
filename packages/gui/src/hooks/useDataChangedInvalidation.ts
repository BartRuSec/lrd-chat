import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { subscribeDataChanged } from '../utils/eventsChannel';

/**
 * The app's single `data:changed` → query-invalidation bridge. The main
 * process broadcasts `{ domain, sessionId? }` after every backend write; this
 * invalidates the matching TanStack query so every window refetches from the
 * one source of truth (no polling, no renderer mirror). Key shape `[domain]`
 * / `[domain, sessionId]` matches the keys the hooks build.
 *
 * Mounted once at the root (main.tsx); unit tests mount it in their
 * QueryClientProvider wrapper to reproduce the exact same behavior.
 */
export const useDataChangedInvalidation = (): void => {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      subscribeDataChanged(({ domain, sessionId }) => {
        queryClient.invalidateQueries({
          queryKey: sessionId ? [domain, sessionId] : [domain],
        });
      }),
    [queryClient],
  );
};

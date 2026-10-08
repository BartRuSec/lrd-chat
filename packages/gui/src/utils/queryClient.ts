import { QueryClient } from '@tanstack/react-query';

/**
 * The app's single QueryClient. It lives here (not in `main.tsx`) because
 * non-React code — `chatStore`'s send orchestration and `finalizeTurn`'s
 * settle read — must reach the same cache the hooks read from: one client,
 * one cache.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Freshness is announced by the push broadcast, never by staleness.
      staleTime: Infinity,
      refetchOnWindowFocus: false,
      gcTime: 5 * 60 * 1000,
    },
  },
});
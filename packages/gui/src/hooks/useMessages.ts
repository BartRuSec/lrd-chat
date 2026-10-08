import { useQuery } from '@tanstack/react-query';
import { eventsChannel } from '../utils/eventsChannel';
import type { Message } from '../types';

/**
 * The per-session message-list query key — `[domain, sessionId]`, the exact
 * shape the root `data:changed` bridge (main.tsx) invalidates.
 */
export const messagesQueryKey = (sessionId: string): readonly ['messages', string] => ['messages', sessionId];

/**
 * The per-session message list — the backend read behind `MessageList`. The
 * main process's SQLite is the single source of truth, read via
 * `messages:get`; freshness is announced by the `data:changed` broadcast
 * (the root bridge invalidates `['messages', sessionId]`), so there is no
 * polling and no renderer-side mirror. While a switch to an uncached session
 * is still loading, the list is EMPTY — not the previous session's rows.
 */
export const useMessages = (sessionId: string | null): { messages: Message[]; isLoading: boolean } => {
  const { data: messages = [], isPending: isLoading } = useQuery({
    queryKey: sessionId ? messagesQueryKey(sessionId) : ['messages', null],
    queryFn: () => eventsChannel().getMessages(sessionId as string),
    enabled: sessionId !== null,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return { messages, isLoading };
};
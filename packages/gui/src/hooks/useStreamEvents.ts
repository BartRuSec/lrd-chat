import { useEffect } from 'react';
import { useChatStore } from '../stores/chatStore';
import { eventsChannel } from '../utils/eventsChannel';

/**
 * The app's single subscription to the AI stream.
 *
 * Mounted once, it forwards every `StreamEvent` to the store, which routes it
 * to the right session's turn. This replaces eight per-channel listeners that
 * were subscribed and torn down on every send and each had to re-filter by
 * session id to avoid firing for concurrent generations.
 */
export const useStreamEvents = (): void => {
  useEffect(() => {
    const electron = eventsChannel();
        return electron.onStreamEvent((envelope) => {
      useChatStore.getState().applyStreamEvent(envelope);
    });
  }, []);
};

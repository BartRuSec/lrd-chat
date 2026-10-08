import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act } from '@testing-library/react';
import { useSessionStore } from './sessionStore';
import type { PendingResponseEntry } from '../types';

// chatStore is a dependency only of switchSession's "clear the background
// response-ready flag" side effect. Mocked so we can assert that contract
// deterministically without loading the full chat store.
const { mockChatGetState, mockChatSetState } = vi.hoisted(() => ({
  mockChatGetState: vi.fn(),
  mockChatSetState: vi.fn(),
}));

vi.mock('./chatStore', () => ({
  useChatStore: {
    getState: mockChatGetState,
    setState: mockChatSetState,
  },
}));

const pendingEntry = (): PendingResponseEntry => ({ messageId: 'm1', createdAt: 0 });

const resetState = (): void => {
  useSessionStore.setState({ activeSessionId: null, pendingSessionId: null });
  mockChatSetState.mockClear();
};

beforeEach(() => {
  resetState();
  mockChatGetState.mockReturnValue({ pendingResponses: new Map() });
});

describe('sessionStore — navigation state only', () => {
  it('starts with no active and no pending session', () => {
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('switchSession selects the session and preserves the pending one', () => {
    act(() => useSessionStore.getState().setPendingSessionId('pending-1'));
    act(() => useSessionStore.getState().switchSession('active-1'));
    expect(useSessionStore.getState().activeSessionId).toBe('active-1');
    expect(useSessionStore.getState().pendingSessionId).toBe('pending-1');
  });

  it('switchSession(null) clears the selection but keeps the pending one', () => {
    act(() => useSessionStore.getState().setPendingSessionId('pending-1'));
    act(() => useSessionStore.getState().switchSession('active-1'));
    act(() => useSessionStore.getState().switchSession(null));
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useSessionStore.getState().pendingSessionId).toBe('pending-1');
    // No id → no pendingResponses lookup.
    expect(mockChatSetState).not.toHaveBeenCalled();
  });

  it('switchSession clears the background "response ready" flag for that session', () => {
    const pending = new Map<string, PendingResponseEntry>([
      ['active-1', pendingEntry()],
      ['other-1', pendingEntry()],
    ]);
    mockChatGetState.mockReturnValue({ pendingResponses: pending });
    act(() => useSessionStore.getState().switchSession('active-1'));
    expect(mockChatSetState).toHaveBeenCalledTimes(1);
    const [next] = mockChatSetState.mock.calls[0];
    expect(next.pendingResponses.has('active-1')).toBe(false);
    expect(next.pendingResponses.has('other-1')).toBe(true);
  });

  it('switchSession does not touch pendingResponses when the session has no flag', () => {
    mockChatGetState.mockReturnValue({ pendingResponses: new Map() });
    act(() => useSessionStore.getState().switchSession('active-1'));
    expect(mockChatSetState).not.toHaveBeenCalled();
  });

  it('setPendingSessionId sets (and clears) the pending session', () => {
    act(() => useSessionStore.getState().setPendingSessionId('pending-1'));
    expect(useSessionStore.getState().pendingSessionId).toBe('pending-1');
    act(() => useSessionStore.getState().setPendingSessionId(null));
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('promotePendingToActive makes the pending session active and clears pending', () => {
    act(() => useSessionStore.getState().setPendingSessionId('pending-1'));
    act(() => useSessionStore.getState().promotePendingToActive());
    expect(useSessionStore.getState().activeSessionId).toBe('pending-1');
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });

  it('promotePendingToActive with no pending sets active to null', () => {
    act(() => useSessionStore.getState().promotePendingToActive());
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(useSessionStore.getState().pendingSessionId).toBeNull();
  });
});

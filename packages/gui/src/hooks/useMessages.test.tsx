import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useMessages } from './useMessages';
import { useDataChangedInvalidation } from './useDataChangedInvalidation';
import { setEventsChannel, emitDataChanged } from '../test/eventsChannel';
import type { Message } from '../types';

const makeMessage = (id: string, sessionId: string, content: string): Message => ({
  id, sessionId, role: 'user', content, createdAt: 0,
});

// --- backend double ------------------------------------------------------
const db = vi.hoisted(() => ({
  getMessages: vi.fn(async (_id?: string): Promise<Message[]> => []),
}));

// A fresh QueryClient + the root data:changed bridge per test — mirrors the
// production wiring in main.tsx so refetch-on-broadcast is exercised for real.
const renderMessages = (sessionId: string | null) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } },
  });
  const Bridge: React.FC = () => {
    useDataChangedInvalidation();
    return null;
  };
  const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <QueryClientProvider client={queryClient}>
      <Bridge />
      {children}
    </QueryClientProvider>
  );
  return renderHook(
    ({ id }: { id: string | null }) => useMessages(id),
    { initialProps: { id: sessionId }, wrapper: Wrapper },
  );
};

beforeEach(() => {
  setEventsChannel(db);
  db.getMessages.mockClear();
});

describe('useMessages — backend list via TanStack Query', () => {
  it('fetches the active session rows on mount', async () => {
    const rows = [makeMessage('m1', 's1', 'hi')];
    db.getMessages.mockResolvedValueOnce(rows);
    const { result } = renderMessages('s1');
    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.messages).toEqual(rows));
    expect(result.current.isLoading).toBe(false);
    expect(db.getMessages).toHaveBeenCalledWith('s1');
  });

  it('is disabled while no session is active — no IPC, empty list', async () => {
    const { result } = renderMessages(null);
    await new Promise((r) => setTimeout(r, 0));
    expect(db.getMessages).not.toHaveBeenCalled();
    expect(result.current.messages).toEqual([]);
  });

  it('refetches when the main broadcasts this session, and ignores other sessions and domains', async () => {
    db.getMessages.mockImplementation(async (id) => {
      const s = id ?? '';
      return [makeMessage(`m-${s}`, s, s)];
    });
    const { result } = renderMessages('s1');
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-s1']));

    // A write to ANOTHER session must not refetch this one.
    db.getMessages.mockClear();
    act(() => emitDataChanged({ domain: 'messages', sessionId: 's2' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(db.getMessages).not.toHaveBeenCalled();

    // A write in another domain must not refetch it either.
    act(() => emitDataChanged({ domain: 'sessions' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(db.getMessages).not.toHaveBeenCalled();

    // A write to THIS session refetches.
    db.getMessages.mockResolvedValueOnce([makeMessage('m1', 's1', 'v1'), makeMessage('m2', 's1', 'v2')]);
    act(() => emitDataChanged({ domain: 'messages', sessionId: 's1' }));
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m1', 'm2']));
  });
});

describe('useMessages — session switching', () => {
  it('queries the new key on switch — the previous session rows never leak', async () => {
    db.getMessages.mockImplementation(async (id) => {
      const s = id ?? '';
      return [makeMessage(`m-${s}`, s, s)];
    });
    const { result, rerender } = renderMessages('s1');
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-s1']));

    rerender({ id: 's2' });
    // While the new key is still loading, the list is EMPTY — not s1's rows.
    expect(result.current.messages).toEqual([]);
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-s2']));
  });

  it('re-switching to a cached session shows its rows immediately (no flash of the other session)', async () => {
    db.getMessages.mockImplementation(async (id) => {
      const s = id ?? '';
      return [makeMessage(`m-${s}`, s, s)];
    });
    const { result, rerender } = renderMessages('s1');
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-s1']));

    rerender({ id: 's2' });
    await waitFor(() => expect(result.current.messages.map((m) => m.id)).toEqual(['m-s2']));

    rerender({ id: 's1' });
    // The s1 key is still cached (staleTime Infinity) — instant.
    expect(result.current.messages.map((m) => m.id)).toEqual(['m-s1']);
  });
});

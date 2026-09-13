import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useAutoResolveIndicators } from './useAutoResolveIndicators';

const { mockGetState, mockSetState, mockAutoResolve } = vi.hoisted(() => ({
  mockGetState: vi.fn(),
  mockSetState: vi.fn(),
  mockAutoResolve: vi.fn(),
}));

vi.mock('../stores/chatStore', () => ({
  useChatStore: {
    getState: () => mockGetState(),
    setState: (state: unknown) => mockSetState(state),
  },
  autoResolveIndicators: (state: unknown, now?: number) => mockAutoResolve(state, now),
}));

const emptySlice = () => ({ pendingResponses: new Map(), backgroundGenerationToast: null });

describe('useAutoResolveIndicators', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mockGetState.mockReturnValue(emptySlice());
    mockAutoResolve.mockReturnValue({});
  });

  it('applies the indicator update immediately on mount', () => {
    const staleUpdate = { pendingResponses: new Map() };
    mockAutoResolve.mockReturnValue(staleUpdate);

    renderHook(() => useAutoResolveIndicators());

    expect(mockAutoResolve).toHaveBeenCalledTimes(1);
    expect(mockSetState).toHaveBeenCalledWith(staleUpdate);
  });

  it('does not call setState when nothing is stale', () => {
    mockAutoResolve.mockReturnValue({});

    renderHook(() => useAutoResolveIndicators());

    expect(mockAutoResolve).toHaveBeenCalledTimes(1);
    expect(mockSetState).not.toHaveBeenCalled();
  });

  it('re-applies on the 30s interval', () => {
    vi.useFakeTimers();
    try {
      mockAutoResolve.mockReturnValue({ pendingResponses: new Map() });
      renderHook(() => useAutoResolveIndicators());
      expect(mockAutoResolve).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(30_000);
      expect(mockAutoResolve).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops applying after unmount (interval is cleaned up)', () => {
    vi.useFakeTimers();
    try {
      mockAutoResolve.mockReturnValue({ pendingResponses: new Map() });
      const { unmount } = renderHook(() => useAutoResolveIndicators());
      expect(mockAutoResolve).toHaveBeenCalledTimes(1);

      unmount();
      vi.advanceTimersByTime(60_000);

      // Only the mount-time call remains — the interval was cleared.
      expect(mockAutoResolve).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

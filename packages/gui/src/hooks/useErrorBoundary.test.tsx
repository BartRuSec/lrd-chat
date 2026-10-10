import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { useErrorBoundary } from './useErrorBoundary';
import { setEventsChannel } from '../test/eventsChannel';

const mockShowToast = vi.hoisted(() => vi.fn());
const mockWriteLog = vi.hoisted(() => vi.fn());

// The hook only reaches the store through `useUiStore.getState().showToast` and
// the backend only through `eventsChannel()` (mocked globally in setup.ts).
vi.mock('../stores/uiStore', () => ({
  useUiStore: { getState: () => ({ showToast: mockShowToast }) },
}));

const Probe = () => {
  useErrorBoundary();
  return null;
};

const fire = (event: Event): void => {
  act(() => {
    window.dispatchEvent(event);
  });
};

describe('useErrorBoundary (F3.6 renderer error surfacing)', () => {
  beforeEach(() => {
    mockShowToast.mockClear();
    mockWriteLog.mockClear();
    // The hook reaches the backend only through eventsChannel(); install a
    // double that captures the fire-and-forget log call.
    setEventsChannel({ writeLog: mockWriteLog });
  });

  afterEach(() => {
    cleanup();
  });

  it('surfaces a window error as a toast AND routes it to the main process log', () => {
    render(<Probe />);
    const err = new Error('boom');
    fire(Object.assign(new Event('error'), { message: 'boom', error: err }));

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', message: 'Unexpected application error: boom' }),
    );
    expect(mockWriteLog).toHaveBeenCalledTimes(1);
    expect(mockWriteLog).toHaveBeenCalledWith({ source: 'window.onerror', message: 'boom', stack: err.stack });
  });

  it('surfaces an unhandled promise rejection (Error reason) with its message and stack', () => {
    render(<Probe />);
    const reason = new Error('rejection blew up');
    fire(Object.assign(new Event('unhandledrejection'), { reason, promise: Promise.resolve() }));

    expect(mockShowToast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', message: 'Unexpected application error: rejection blew up' }),
    );
    expect(mockWriteLog).toHaveBeenCalledWith({
      source: 'window.unhandledrejection',
      message: 'rejection blew up',
      stack: reason.stack,
    });
  });

  it('surfaces a non-Error rejection reason as a plain message with no stack', () => {
    render(<Probe />);
    fire(Object.assign(new Event('unhandledrejection'), { reason: 'just a string', promise: Promise.resolve() }));

    expect(mockWriteLog).toHaveBeenCalledWith({
      source: 'window.unhandledrejection',
      message: 'just a string',
      stack: undefined,
    });
  });

  it('stops routing after the hook unmounts (no leaked listeners)', () => {
    const { unmount } = render(<Probe />);
    unmount();
    // No `error` instance in the payload: dispatching a bare 'error' event after
    // unmount must reach no (removed) listener, and vitest must not surface a
    // synthetic uncaught error of its own.
    fire(Object.assign(new Event('error'), { message: 'after unmount' }));

    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockWriteLog).not.toHaveBeenCalled();
  });
});

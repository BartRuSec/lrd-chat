import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DATA_CHANGED_CHANNEL } from '@lrd-chat/shared/constants';

const mockSend = vi.fn();
const mockSend2 = vi.fn();
const mockGetAllWindows = vi.fn();

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: mockGetAllWindows },
}));

const liveWindow = (send: ReturnType<typeof vi.fn>): { webContents: { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean } } => ({
  webContents: { send, isDestroyed: () => false },
});
const destroyedWindow = (): { webContents: { send: ReturnType<typeof vi.fn>; isDestroyed: () => boolean } } => ({
  webContents: { send: vi.fn(), isDestroyed: () => true },
});

const { notifier, registerConcreteNotifier, createBrowserWindowNotifier } = await import('./notify.js');

describe('notify/notify.ts (the data:changed leaf)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Runs FIRST by declaration order: it checks the default no-op before any
  // test installs the concrete notifier.
  it('the default singleton is a no-op (tests and startup recovery run before the install)', () => {
    // Must not throw, and must never touch BrowserWindow.
    expect(() => notifier.notifyChanged('sessions')).not.toThrow();
    expect(mockGetAllWindows).not.toHaveBeenCalled();
  });

  it('registerConcreteNotifier installs the concrete implementation on the shared singleton', () => {
    mockGetAllWindows.mockReturnValue([liveWindow(mockSend)]);
    registerConcreteNotifier(createBrowserWindowNotifier());

    notifier.notifyChanged('messages');

    expect(mockSend).toHaveBeenCalledWith(DATA_CHANGED_CHANNEL, { domain: 'messages' });
  });

  it('includes the sessionId in the payload when one is given', () => {
    mockGetAllWindows.mockReturnValue([liveWindow(mockSend)]);
    registerConcreteNotifier(createBrowserWindowNotifier());

    notifier.notifyChanged('messages', 's9');

    expect(mockSend).toHaveBeenCalledWith(DATA_CHANGED_CHANNEL, { domain: 'messages', sessionId: 's9' });
  });

  it('skips destroyed windows and still reaches every live one (fire-and-forget)', () => {
    mockGetAllWindows.mockReturnValue([destroyedWindow(), liveWindow(mockSend), liveWindow(mockSend2)]);
    registerConcreteNotifier(createBrowserWindowNotifier());

    notifier.notifyChanged('mcp');

    expect(mockSend).toHaveBeenCalledWith(DATA_CHANGED_CHANNEL, { domain: 'mcp' });
    expect(mockSend2).toHaveBeenCalledWith(DATA_CHANGED_CHANNEL, { domain: 'mcp' });
  });
});
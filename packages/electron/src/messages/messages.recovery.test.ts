import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockData, mockNotifyChanged } = vi.hoisted(() => ({
  mockData: {
    findInterruptedSessionIds: vi.fn(() => [] as string[]),
    addMessage: vi.fn(),
  },
  mockNotifyChanged: vi.fn(),
}));

vi.mock('./messages.data.js', () => ({
  findInterruptedSessionIds: mockData.findInterruptedSessionIds,
  addMessage: mockData.addMessage,
}));

vi.mock('../notify/notify.js', () => ({
  notifier: { notifyChanged: mockNotifyChanged },
}));

import { recoverInterruptedGenerations, STOPPED_MARKER } from './messages.recovery.js';

describe('recoverInterruptedGenerations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockData.findInterruptedSessionIds.mockReturnValue([]);
  });

  it('does nothing when no session was left mid-generation', () => {
    recoverInterruptedGenerations();

    expect(mockData.addMessage).not.toHaveBeenCalled();
    expect(mockNotifyChanged).not.toHaveBeenCalled();
  });

  it('appends one system stop marker per interrupted session and announces each', () => {
    mockData.findInterruptedSessionIds.mockReturnValue(['s1', 's2']);

    recoverInterruptedGenerations();

    expect(mockData.addMessage).toHaveBeenCalledTimes(2);
    expect(mockData.addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', role: 'system', content: STOPPED_MARKER }),
    );
    expect(mockData.addMessage).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's2', role: 'system', content: STOPPED_MARKER }),
    );
    expect(mockNotifyChanged).toHaveBeenCalledWith('messages', 's1');
    expect(mockNotifyChanged).toHaveBeenCalledWith('messages', 's2');
  });

  it('one failing session does not block the others', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mockData.findInterruptedSessionIds.mockReturnValue(['bad', 'good']);
    mockData.addMessage.mockImplementationOnce(() => {
      throw new Error('FK violation');
    });

    expect(() => recoverInterruptedGenerations()).not.toThrow();

    expect(mockData.addMessage).toHaveBeenCalledTimes(2);
    expect(mockNotifyChanged).toHaveBeenCalledTimes(1);
    expect(mockNotifyChanged).toHaveBeenCalledWith('messages', 'good');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Message } from '../types.js';

const mockDb = {
  getMessages: vi.fn(() => [] as Message[]),
  addMessage: vi.fn((message: Omit<Message, 'createdAt'>) => ({ ...message, createdAt: 1 })),
  autoAssignCategoryForSession: vi.fn(() => null as string | null),
};

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock('../db/db', () => ({
  getMessages: mockDb.getMessages,
  addMessage: mockDb.addMessage,
  autoAssignCategoryForSession: mockDb.autoAssignCategoryForSession,
}));

const { registerMessageHandlers } = await import('./messages.js');

describe('Message IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { ipcMain } = await import('electron');
    ipcHandleMock = ipcMain.handle;
    registerMessageHandlers();
  });

  const findHandler = (channel: string) => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === channel
    )?.[1];
    expect(handler).toBeDefined();
    return handler;
  };

  it('messages:add persists the message then checks auto-assignment for a user message', () => {
    mockDb.autoAssignCategoryForSession.mockReturnValue('cat-1');
    const handler = findHandler('messages:add');
    const message = { id: 'm1', sessionId: 's1', role: 'user' as const, content: 'hi' };

    const result = handler({}, message);

    expect(mockDb.addMessage).toHaveBeenCalledWith(message);
    expect(mockDb.autoAssignCategoryForSession).toHaveBeenCalledWith('s1');
    expect(result).toEqual({ ...message, createdAt: 1, autoAssignedCategoryId: 'cat-1' });
  });

  it('messages:add checks auto-assignment for an assistant message too', () => {
    const handler = findHandler('messages:add');
    const message = { id: 'm2', sessionId: 's1', role: 'assistant' as const, content: 'hello' };

    handler({}, message);

    expect(mockDb.autoAssignCategoryForSession).toHaveBeenCalledWith('s1');
  });

  it('messages:add skips the auto-assign check for a system message', () => {
    const handler = findHandler('messages:add');
    const message = { id: 'm3', sessionId: 's1', role: 'system' as const, content: '⏹ Generation stopped' };

    const result = handler({}, message);

    expect(mockDb.autoAssignCategoryForSession).not.toHaveBeenCalled();
    expect(result.autoAssignedCategoryId).toBeNull();
  });

  it('messages:add wraps db errors', () => {
    mockDb.addMessage.mockImplementation(() => {
      throw new Error('boom');
    });
    const handler = findHandler('messages:add');

    expect(() => handler({}, { id: 'm1', sessionId: 's1', role: 'user', content: 'hi' })).toThrow(
      'Failed to add message:',
    );
  });

  it('messages:get delegates to db and wraps errors', () => {
    const handler = findHandler('messages:get');
    handler({}, 's1');
    expect(mockDb.getMessages).toHaveBeenCalledWith('s1');

    mockDb.getMessages.mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => handler({}, 's1')).toThrow('Failed to get messages:');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../types.js';

const mockSessions: Session[] = [];

const mockDb = {
  createSession: vi.fn((session: Omit<Session, 'createdAt' | 'updatedAt'>) => ({
    ...session,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  deleteSession: vi.fn(),
  renameSession: vi.fn(),
  getSession: vi.fn(),
  getAllSessions: vi.fn(() => mockSessions),
  reorderSessions: vi.fn(),
  searchSessionsByContent: vi.fn(() => [] as Array<{ sessionId: string; matchCount: number; snippet: string | null }>),
};

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock('../db/db', () => ({
  createSession: mockDb.createSession,
  deleteSession: mockDb.deleteSession,
  renameSession: mockDb.renameSession,
  getSession: mockDb.getSession,
  getAllSessions: mockDb.getAllSessions,
  reorderSessions: mockDb.reorderSessions,
  searchSessionsByContent: mockDb.searchSessionsByContent,
}));

const { registerSessionHandlers } = await import('./sessions.js');

describe('Session IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockSessions.length = 0;
    const { ipcMain } = await import('electron');
    ipcHandleMock = ipcMain.handle;
    registerSessionHandlers();
  });

  it('createSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:create'
    )?.[1];

    expect(handler).toBeDefined();

    const result = handler(
      {},
      'Test Session',
      'gpt-4',
      'You are helpful'
    );

    expect(mockDb.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Test Session',
        model: 'gpt-4',
        systemPrompt: 'You are helpful',
      })
    );
    expect(result.name).toBe('Test Session');
    expect(result.model).toBe('gpt-4');
  });

  it('deleteSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:delete'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, 'session-123');

    expect(mockDb.deleteSession).toHaveBeenCalledWith('session-123');
  });

  it('renameSession handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:rename'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, 'session-123', 'New Name');

    expect(mockDb.renameSession).toHaveBeenCalledWith('session-123', 'New Name');
  });

  it('reorderSessions handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:reorder'
    )?.[1];

    expect(handler).toBeDefined();

    handler({}, ['a', 'b', 'c']);

    expect(mockDb.reorderSessions).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('reorderSessions handler wraps db errors', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:reorder'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.reorderSessions.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, ['a'])).toThrow('Failed to reorder sessions:');
  });

  it('searchSessionsByContent handler', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:search'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.searchSessionsByContent.mockReturnValue([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);

    const result = handler({}, 'matched phrase');

    expect(mockDb.searchSessionsByContent).toHaveBeenCalledWith('matched phrase');
    expect(result).toEqual([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);
  });

  it('searchSessionsByContent handler wraps db errors', () => {
    const handler = ipcHandleMock.mock.calls.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (call: any[]) => call[0] === 'session:search'
    )?.[1];

    expect(handler).toBeDefined();

    mockDb.searchSessionsByContent.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, 'boom query')).toThrow('Failed to search sessions:');
  });
});

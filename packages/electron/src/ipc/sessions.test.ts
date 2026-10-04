import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../types.js';

const mockSessions = {
  createSession: vi.fn((session: Omit<Session, 'createdAt' | 'updatedAt'>) => ({
    ...session,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })),
  forkSession: vi.fn(),
  deleteSession: vi.fn(),
  renameSession: vi.fn(),
  getSession: vi.fn(() => null as Session | null),
  getAllSessions: vi.fn(() => [] as Session[]),
  reorderSessions: vi.fn(),
  moveSessionToCategory: vi.fn((sessionId: string, categoryId: string | null) => ({
    id: sessionId, name: 'S', model: 'gpt-4', systemPrompt: '', categoryId, createdAt: 1, updatedAt: 1,
  }) as Session),
};

const mockSearchSessionsByContent = vi.fn(() => [] as Array<{ sessionId: string; matchCount: number; snippet: string | null }>);

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
  },
}));

vi.mock('../sessions/sessions.js', () => mockSessions);

vi.mock('../messages/messages.js', () => ({
  searchSessionsByContent: mockSearchSessionsByContent,
}));

const { registerSessionHandlers } = await import('./sessions.js');

describe('Session IPC Handlers', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let ipcHandleMock: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { ipcMain } = await import('electron');
    ipcHandleMock = ipcMain.handle;
    registerSessionHandlers();
  });

  const findHandler = (channel: string) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ipcHandleMock.mock.calls.find((call: any[]) => call[0] === channel)?.[1];

  it('createSession handler', () => {
    const handler = findHandler('session:create');
    expect(handler).toBeDefined();

    const result = handler({}, 'Test Session', 'gpt-4', 'You are helpful');

    expect(mockSessions.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Test Session',
        model: 'gpt-4',
        systemPrompt: 'You are helpful',
      })
    );
    expect(result.name).toBe('Test Session');
    expect(result.model).toBe('gpt-4');
  });

  it('forkSession handler', () => {
    const handler = findHandler('session:fork');
    expect(handler).toBeDefined();

    handler({}, 'source-1', 'anchor-1', 'prefix', 'Forked');

    expect(mockSessions.forkSession).toHaveBeenCalledWith(
      expect.objectContaining({ sourceSessionId: 'source-1', anchorMessageId: 'anchor-1', mode: 'prefix', newName: 'Forked' }),
    );
  });

  it('deleteSession handler', () => {
    const handler = findHandler('session:delete');
    expect(handler).toBeDefined();

    handler({}, 'session-123');

    expect(mockSessions.deleteSession).toHaveBeenCalledWith('session-123');
  });

  it('renameSession handler', () => {
    const handler = findHandler('session:rename');
    expect(handler).toBeDefined();

    handler({}, 'session-123', 'New Name');

    expect(mockSessions.renameSession).toHaveBeenCalledWith('session-123', 'New Name');
  });

  it('reorderSessions handler', () => {
    const handler = findHandler('session:reorder');
    expect(handler).toBeDefined();

    handler({}, ['a', 'b', 'c']);

    expect(mockSessions.reorderSessions).toHaveBeenCalledWith(['a', 'b', 'c']);
  });

  it('reorderSessions handler wraps errors', () => {
    const handler = findHandler('session:reorder');
    expect(handler).toBeDefined();

    mockSessions.reorderSessions.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, ['a'])).toThrow('Failed to reorder sessions:');
  });

  it('session:setCategory handler delegates to moveSessionToCategory and returns its result', () => {
    const handler = findHandler('session:setCategory');
    expect(handler).toBeDefined();

    const assigned = handler({}, 'session-123', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    expect(mockSessions.moveSessionToCategory).toHaveBeenCalledWith('session-123', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    expect(assigned).toEqual(expect.objectContaining({ id: 'session-123', categoryId: 'cat-1' }));

    const unassigned = handler({}, 'session-123', null);
    expect(mockSessions.moveSessionToCategory).toHaveBeenCalledWith('session-123', null, undefined);
    expect(unassigned).toEqual(expect.objectContaining({ id: 'session-123', categoryId: null }));
  });

  it('session:setCategory handler wraps errors', () => {
    const handler = findHandler('session:setCategory');
    expect(handler).toBeDefined();

    // `mockImplementationOnce`, not `mockImplementation` — the latter would
    // leak this throwing behavior into every later test in this file (vi's
    // `clearAllMocks()` resets call history, not a custom implementation).
    mockSessions.moveSessionToCategory.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, 'session-123', 'cat-1')).toThrow('Failed to set session category:');
  });

  // The centroid fold/unfold/rebuild orchestration itself is no longer this
  // file's concern — it moved to `sessions/sessions.category.ts`'s
  // `moveSessionToCategory`, with its own direct unit coverage in
  // `sessions/sessions.category.test.ts`. This file only verifies the IPC
  // handler delegates correctly (above) and wraps errors.

  it('searchSessionsByContent handler', () => {
    const handler = findHandler('session:search');
    expect(handler).toBeDefined();

    mockSearchSessionsByContent.mockReturnValue([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);

    const result = handler({}, 'matched phrase');

    expect(mockSearchSessionsByContent).toHaveBeenCalledWith('matched phrase');
    expect(result).toEqual([
      { sessionId: 'session-123', matchCount: 2, snippet: '…the matched phrase…' },
    ]);
  });

  it('searchSessionsByContent handler wraps errors', () => {
    const handler = findHandler('session:search');
    expect(handler).toBeDefined();

    mockSearchSessionsByContent.mockImplementation(() => {
      throw new Error('boom');
    });

    expect(() => handler({}, 'boom query')).toThrow('Failed to search sessions:');
  });
});

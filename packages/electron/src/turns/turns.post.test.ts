import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Message, Session } from '../types.js';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  renameSession: vi.fn(),
  generateSessionTitle: vi.fn(),
  generateHeuristicTitle: vi.fn(),
  getMessages: vi.fn(),
  classifySession: vi.fn(),
  notifyChanged: vi.fn(),
}));

vi.mock('../sessions/sessions.js', () => ({
  getSession: m.getSession,
  renameSession: m.renameSession,
  generateSessionTitle: m.generateSessionTitle,
  generateHeuristicTitle: m.generateHeuristicTitle,
}));
vi.mock('../messages/messages.js', () => ({ getMessages: m.getMessages }));
vi.mock('../classification/classification.js', () => ({ classifySession: m.classifySession }));
vi.mock('../notify/notify.js', () => ({ notifier: { notifyChanged: m.notifyChanged } }));
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

import { runPostTurnWork } from './turns.post.js';

const session = (name: string): Session =>
  ({ id: 's1', name, model: '', systemPrompt: '', categoryId: null, createdAt: 1, updatedAt: 1 }) as Session;
const msg = (role: Message['role'], content: string): Message =>
  ({ id: crypto.randomUUID(), sessionId: 's1', role, content, createdAt: 1 }) as Message;

const emit = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  m.getSession.mockReturnValue(session('New Chat'));
  m.getMessages.mockReturnValue([msg('user', 'How do I center a div?'), msg('assistant', 'Use flexbox.')]);
  m.generateSessionTitle.mockResolvedValue('Centering a div');
  m.generateHeuristicTitle.mockReturnValue('How do I center');
  m.classifySession.mockResolvedValue({ outcome: 'skipped', categoryId: null });
});

describe('runPostTurnWork — titling', () => {
  it('renames a "New Chat" session with the AI title and broadcasts sessions', async () => {
    await runPostTurnWork('s1', emit);

    expect(m.generateSessionTitle).toHaveBeenCalledWith({ messages: m.getMessages.mock.results[0].value, mode: 'initial' });
    expect(m.renameSession).toHaveBeenCalledWith('s1', 'Centering a div');
    expect(m.notifyChanged).toHaveBeenCalledWith('sessions');
  });

  it('also renames numbered "New Chat #N" sessions', async () => {
    m.getSession.mockReturnValue(session('New Chat #3'));
    await runPostTurnWork('s1', emit);
    expect(m.renameSession).toHaveBeenCalledWith('s1', 'Centering a div');
  });

  it('does nothing for a session with a custom name (neither title nor classification)', async () => {
    m.getSession.mockReturnValue(session('My Custom Name'));
    await runPostTurnWork('s1', emit);

    expect(m.generateSessionTitle).not.toHaveBeenCalled();
    expect(m.classifySession).not.toHaveBeenCalled();
    expect(m.renameSession).not.toHaveBeenCalled();
  });

  it('falls back to the heuristic title when the AI call fails', async () => {
    m.generateSessionTitle.mockRejectedValue(new Error('model down'));
    await runPostTurnWork('s1', emit);
    expect(m.renameSession).toHaveBeenCalledWith('s1', 'How do I center');
  });

  it('falls back to the heuristic title when the AI title is too short to be one', async () => {
    m.generateSessionTitle.mockResolvedValue('x');
    await runPostTurnWork('s1', emit);
    expect(m.renameSession).toHaveBeenCalledWith('s1', 'How do I center');
  });

  it('skips the rename when both the AI title and the heuristic are "New Chat"', async () => {
    m.generateSessionTitle.mockResolvedValue('New Chat');
    m.generateHeuristicTitle.mockReturnValue('New Chat');
    await runPostTurnWork('s1', emit);
    expect(m.renameSession).not.toHaveBeenCalled();
  });

  it('does not overwrite a name the user set while the AI title was generating', async () => {
    m.getSession.mockReturnValueOnce(session('New Chat')).mockReturnValue(session('Renamed by me'));
    await runPostTurnWork('s1', emit);
    expect(m.renameSession).not.toHaveBeenCalled();
  });

  it('still titles a tool-only turn (empty assistant text) and classifies from the last real answer', async () => {
    const withTools = { ...msg('assistant', ''), toolCalls: [{ callId: 'c1', toolName: 'search', serverName: 'web', status: 'done' }] } as Message;
    m.getMessages.mockReturnValue([msg('user', 'check this'), withTools]);
    await runPostTurnWork('s1', emit);

    expect(m.generateSessionTitle).toHaveBeenCalledWith({ messages: [expect.anything(), withTools], mode: 'initial' });
    expect(m.classifySession).toHaveBeenCalledWith({ sessionId: 's1', userMsg: 'check this', aiMsg: '' });
    expect(m.renameSession).toHaveBeenCalledWith('s1', 'Centering a div');
  });

  it('does nothing without a user message to title from', async () => {
    m.getMessages.mockReturnValue([msg('assistant', 'orphan')]);
    await runPostTurnWork('s1', emit);
    expect(m.generateSessionTitle).not.toHaveBeenCalled();
    expect(m.classifySession).not.toHaveBeenCalled();
  });
});

describe('runPostTurnWork — classification', () => {
  it('classifies from the first exchange and tells the renderer which category was assigned', async () => {
    m.classifySession.mockResolvedValue({ outcome: 'classified', categoryId: 'cat-1' });
    await runPostTurnWork('s1', emit);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: 'session-categorized', categoryId: 'cat-1' }));

    expect(m.classifySession).toHaveBeenCalledWith({ sessionId: 's1', userMsg: 'How do I center a div?', aiMsg: 'Use flexbox.' });
  });

  it('stays silent when nothing was assigned', async () => {
    await runPostTurnWork('s1', emit);
    await Promise.resolve();
    expect(emit).not.toHaveBeenCalled();
  });

  it('classification does not wait on (or depend on) titling', async () => {
    m.generateSessionTitle.mockRejectedValue(new Error('model down'));
    m.classifySession.mockResolvedValue({ outcome: 'classified', categoryId: 'cat-2' });
    await runPostTurnWork('s1', emit);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: 'session-categorized', categoryId: 'cat-2' }));
  });
});

describe('runPostTurnWork — resilience', () => {
  it('never throws, even when a dependency does', async () => {
    m.getMessages.mockImplementation(() => {
      throw new Error('db gone');
    });
    await expect(runPostTurnWork('s1', emit)).resolves.toBeUndefined();
  });
});

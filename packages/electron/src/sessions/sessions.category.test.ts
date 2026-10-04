import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../types.js';

const mockSessionsData = {
  setSessionCategoryRow: vi.fn((sessionId: string, categoryId: string | null) => {
    const session = mockSessions.find((s) => s.id === sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return { ...session, categoryId };
  }),
  getSession: vi.fn(() => null as Session | null),
};

const mockSessions: Session[] = [];

const mockMessages = {
  getFirstExchangeText: vi.fn(() => null as { userMsg: string; aiMsg: string } | null),
};

const mockCentroid = {
  getCategoryMemberCount: vi.fn(() => 0), // well under the cap by default — the fold/unfold path
  foldSessionIntoCategoryCentroid: vi.fn(),
  unfoldSessionFromCategoryCentroid: vi.fn(),
  centroidRebuildScheduler: { scheduleRebuild: vi.fn() },
};

const mockResolveEmbeddings = vi.fn(() => null as { key: string; embed: (texts: string[]) => Promise<Float32Array[]> } | null);

vi.mock('./sessions.data.js', () => mockSessionsData);

vi.mock('../messages/messages.js', () => mockMessages);

vi.mock('../classification/classification.centroid.js', () => ({
  getCategoryMemberCount: mockCentroid.getCategoryMemberCount,
  foldSessionIntoCategoryCentroid: mockCentroid.foldSessionIntoCategoryCentroid,
  unfoldSessionFromCategoryCentroid: mockCentroid.unfoldSessionFromCategoryCentroid,
  centroidRebuildScheduler: mockCentroid.centroidRebuildScheduler,
}));

vi.mock('../classification/classification.embeddingClassifier.js', () => ({
  sessionEmbeddingText: (userMsg: string, aiMsg: string) => `${userMsg}|${aiMsg}`,
  withE5Prefix: (_key: string, _kind: 'query' | 'passage', texts: string[]) => texts,
}));

vi.mock('../embeddings/embeddings.js', () => ({
  resolveEmbeddings: mockResolveEmbeddings,
}));

const { moveSessionToCategory } = await import('./sessions.category.js');

describe('moveSessionToCategory', () => {
  const seedSession = (categoryId: string | null) => {
    mockSessions.length = 0;
    const session: Session = { id: 's1', name: 'S', model: 'gpt-4', systemPrompt: '', categoryId, createdAt: 1, updatedAt: 1 };
    mockSessions.push(session);
    mockSessionsData.getSession.mockReturnValue(session);
  };

  const flush = () => new Promise((r) => setTimeout(r, 0));

  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionsData.setSessionCategoryRow.mockImplementation((sessionId: string, categoryId: string | null) => {
      const session = mockSessions.find((s) => s.id === sessionId);
      if (!session) throw new Error(`Session not found: ${sessionId}`);
      return { ...session, categoryId };
    });
  });

  it('assigns (sessionId, categoryId) incl. null and returns the updated session', () => {
    seedSession(null);

    const assigned = moveSessionToCategory('s1', 'cat-1');
    expect(mockSessionsData.setSessionCategoryRow).toHaveBeenCalledWith('s1', 'cat-1');
    expect(assigned).toEqual(expect.objectContaining({ id: 's1', categoryId: 'cat-1' }));

    const unassigned = moveSessionToCategory('s1', null);
    expect(mockSessionsData.setSessionCategoryRow).toHaveBeenCalledWith('s1', null);
    expect(unassigned).toEqual(expect.objectContaining({ id: 's1', categoryId: null }));
  });

  it('propagates a setSessionCategoryRow failure', () => {
    seedSession(null);
    mockSessionsData.setSessionCategoryRow.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    expect(() => moveSessionToCategory('s1', 'cat-1')).toThrow('boom');
  });

  it('does nothing extra when no embeddingsConfig is passed', async () => {
    seedSession(null);
    moveSessionToCategory('s1', 'cat-1');
    await flush();
    expect(mockResolveEmbeddings).not.toHaveBeenCalled();
    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
  });

  it('does nothing extra when the category is unchanged (same id)', async () => {
    seedSession('cat-1');
    moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();
    expect(mockResolveEmbeddings).not.toHaveBeenCalled();
  });

  it('folds into the destination category only (moving from top level)', async () => {
    seedSession(null);
    const vector = new Float32Array([1, 0]);
    mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
    mockMessages.getFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });

    moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();

    expect(mockCentroid.unfoldSessionFromCategoryCentroid).not.toHaveBeenCalled();
    expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', vector);
  });

  it('unfolds from the source AND folds into the destination when moving between two categories', async () => {
    seedSession('cat-old');
    const vector = new Float32Array([0, 1]);
    mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
    mockMessages.getFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });

    moveSessionToCategory('s1', 'cat-new', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();

    expect(mockCentroid.unfoldSessionFromCategoryCentroid).toHaveBeenCalledWith('cat-old', vector);
    expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-new', vector);
  });

  it('unfolds from the source only when moving to top level (null)', async () => {
    seedSession('cat-old');
    const vector = new Float32Array([1, 1]);
    mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockResolvedValue([vector]) });
    mockMessages.getFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });

    moveSessionToCategory('s1', null, { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();

    expect(mockCentroid.unfoldSessionFromCategoryCentroid).toHaveBeenCalledWith('cat-old', vector);
    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
  });

  it('does nothing when no embeddings backend is usable (resolveEmbeddings returns null)', async () => {
    seedSession(null);
    mockResolveEmbeddings.mockReturnValue(null);

    moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();

    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
  });

  it('does nothing when the session has no messages yet', async () => {
    seedSession(null);
    mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn() });
    mockMessages.getFirstExchangeText.mockReturnValue(null);

    moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });
    await flush();

    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
  });

  it('the move itself is synchronous — the returned session does not wait on the fold/unfold embed call', () => {
    seedSession(null);
    let resolveEmbed: (v: Float32Array[]) => void = () => {};
    mockResolveEmbeddings.mockReturnValue({
      key: 'local:m1',
      embed: () => new Promise((r) => { resolveEmbed = r; }),
    });
    mockMessages.getFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });

    const result = moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' });

    expect(result).toEqual(expect.objectContaining({ id: 's1', categoryId: 'cat-1' }));
    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled(); // still pending
    resolveEmbed([new Float32Array([1, 0])]); // avoid an unhandled-rejection dangling from the test
  });

  it('a failed embed never surfaces as a move failure', async () => {
    seedSession(null);
    mockResolveEmbeddings.mockReturnValue({ key: 'local:m1', embed: vi.fn().mockRejectedValue(new Error('boom')) });
    mockMessages.getFirstExchangeText.mockReturnValue({ userMsg: 'hi', aiMsg: 'hello' });

    expect(() => moveSessionToCategory('s1', 'cat-1', { embeddingsProvider: 'local', localEmbeddingsModelId: 'm1' })).not.toThrow();
    await flush();
    expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../types.js';

const mockDb = {
  getSession: vi.fn(() => null as Session | null),
};

const mockCentroid = {
  ensureCategoryEmbeddings: vi.fn(async () => {}),
  getActiveClassifiableCategories: vi.fn(() => [] as Array<{ id: string; embedding: Float32Array }>),
  commitAutoClassification: vi.fn(() => null as string | null),
  commitAutoClassifications: vi.fn(() => [] as string[]),
  foldSessionIntoCategoryCentroid: vi.fn(),
  foldSessionsIntoCategoryCentroid: vi.fn(),
  getUnassignedSessionsForClassification: vi.fn(() => [] as Array<{ id: string; userMsg: string; aiMsg: string }>),
};

const mockNotifyChanged = vi.fn();

vi.mock('../notify/notify.js', () => ({
  notifier: { notifyChanged: mockNotifyChanged },
}));

// `classification.ts` logs failures through the F3.6 module logger (not
// `console`) — stub it so the "the failure is logged" assertions target the
// logger's `error` call.
const mockLogError = vi.fn();
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: mockLogError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

const mockEmbedTextsApi = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockEmbedTextsLocal = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockIsModelDownloaded = vi.fn(() => true);
const mockPickBestCategory = vi.fn(() => null as { categoryId: string; score: number; runnerUp?: { categoryId: string; score: number } } | null);

vi.mock('../sessions/sessions.data.js', () => ({
  getSession: mockDb.getSession,
}));

vi.mock('./classification.centroid.js', () => ({
  ensureCategoryEmbeddings: mockCentroid.ensureCategoryEmbeddings,
  getActiveClassifiableCategories: mockCentroid.getActiveClassifiableCategories,
  commitAutoClassification: mockCentroid.commitAutoClassification,
  commitAutoClassifications: mockCentroid.commitAutoClassifications,
  foldSessionIntoCategoryCentroid: mockCentroid.foldSessionIntoCategoryCentroid,
  foldSessionsIntoCategoryCentroid: mockCentroid.foldSessionsIntoCategoryCentroid,
  getUnassignedSessionsForClassification: mockCentroid.getUnassignedSessionsForClassification,
  unfoldSessionFromCategoryCentroid: vi.fn(),
  centroidRebuildScheduler: { onStatusChange: vi.fn() },
}));

vi.mock('./classification.classifier.js', () => ({
  sessionEmbeddingText: (userMsg: string, aiMsg: string) => `${userMsg}|${aiMsg}`,
  pickBestCategory: mockPickBestCategory,
  scoreCategories: () => [],
  withE5Prefix: (_key: string, _kind: 'query' | 'passage', texts: string[]) => texts,
}));

// `resolveEmbeddings` itself is NOT mocked — its real dispatch logic (in
// `embeddings/embeddings.ts`) runs for real here, so these tests keep
// verifying the actual key format / local-vs-api routing `classifySession`/
// `classifyAllSessions`/`refreshCentroids` depend on. Only its two backend
// primitives (private to `embeddings/`) are stubbed, since there's no live
// embeddings endpoint in CI. See `embeddings/embeddings.test.ts` for
// `resolveEmbeddings`'s own direct, module-local unit coverage.
vi.mock('../embeddings/embeddings.api.js', () => ({
  embedTexts: mockEmbedTextsApi,
}));

vi.mock('../embeddings/embeddings.local.js', () => ({
  embedTextsLocal: mockEmbedTextsLocal,
  isModelDownloaded: mockIsModelDownloaded,
  requestDownload: vi.fn(),
  deleteModel: vi.fn(),
  // The real `embeddings.ts` (loaded unmocked here) re-exports this class from
  // the mocked file — the factory must provide it or the `instanceof` check in
  // `classifyAllSessions`'s catch would run against `undefined`.
  EmbeddingsTimeoutError: class EmbeddingsTimeoutError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'EmbeddingsTimeoutError';
    }
  },
}));

// `calibrateMatching`'s own concern is resolving the embeddings backend and
// applying the floor/margin defaults — the calibration test itself (real db
// queries) is unit-tested directly in `classification.calibration.test.ts`.
const mockRunCalibration = vi.fn();
vi.mock('./classification.calibration.js', () => ({
  checkCalibrationEligibility: vi.fn(),
  runCalibration: mockRunCalibration,
}));

// Settings are main-process-owned — the module under test reads them via
// getSettings()/getEmbeddingsConfig(). The mock is mutated per-test (the
// `mock` prefix is required for vi.mock factory hoisting).
const mockSettings = {
  embeddingsProvider: 'api' as 'api' | 'local',
  apiEndpoint: 'http://localhost:8000/v1',
  apiKey: undefined as string | undefined,
  apiType: 'openai' as 'openai' | 'anthropic',
  embeddingsModel: 'text-embedding-3-small' as string | undefined,
  localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
  matchThreshold: undefined as number | undefined,
  matchMargin: undefined as number | undefined,
  autoClassifyEnabled: undefined as boolean | undefined,
};

vi.mock('../settings/settings.js', () => ({
  getSettings: () => mockSettings,
  getEmbeddingsConfig: () => ({
    embeddingsProvider: mockSettings.embeddingsProvider,
    apiEndpoint: mockSettings.apiEndpoint,
    apiKey: mockSettings.apiKey,
    apiType: mockSettings.apiType,
    embeddingsModel: mockSettings.embeddingsModel,
    localEmbeddingsModelId: mockSettings.localEmbeddingsModelId,
    matchThreshold: mockSettings.matchThreshold,
    matchMargin: mockSettings.matchMargin,
    autoClassifyEnabled: mockSettings.autoClassifyEnabled,
  }),
}));

const classification = await import('./classification.js');

// The error class exactly as `classification.ts` sees it — through the real
// (unmocked) `embeddings.ts` entry point, which re-exports it from the
// mocked `embeddings.local.js` above. Same identity, so `instanceof` matches.
const { EmbeddingsTimeoutError } = await import('../embeddings/embeddings.js');

describe('classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSettings.embeddingsProvider = 'api';
    mockSettings.apiEndpoint = 'http://localhost:8000/v1';
    mockSettings.apiKey = undefined;
    mockSettings.apiType = 'openai';
    mockSettings.embeddingsModel = 'text-embedding-3-small';
    mockSettings.localEmbeddingsModelId = 'Xenova/multilingual-e5-small';
    mockSettings.matchThreshold = undefined;
    mockSettings.matchMargin = undefined;
    mockSettings.autoClassifyEnabled = undefined;
    mockEmbedTextsApi.mockImplementation(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
    mockEmbedTextsLocal.mockImplementation(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
    mockIsModelDownloaded.mockReturnValue(true);
    mockPickBestCategory.mockReturnValue(null);
    mockCentroid.ensureCategoryEmbeddings.mockResolvedValue(undefined);
  });

  describe('classifySession', () => {
    const baseParams = { sessionId: 's1', userMsg: 'hi', aiMsg: 'hello' };

    it('skips without any db/network work when apiType is anthropic (API mode)', async () => {
      mockSettings.apiType = 'anthropic';
      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips without any db/network work when autoClassifyEnabled is false — the master switch is off', async () => {
      mockSettings.autoClassifyEnabled = false;
      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips when no embeddings model is configured (API mode)', async () => {
      mockSettings.embeddingsModel = undefined;
      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
    });

    it('skips when the local model is not downloaded (Local mode)', async () => {
      mockIsModelDownloaded.mockReturnValue(false);
      mockSettings.embeddingsProvider = 'local';
      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockDb.getSession).not.toHaveBeenCalled();
    });

    it('skips when the session is already categorized', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: 'already', name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });

      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
    });

    it('skips when the session is not found', async () => {
      mockDb.getSession.mockReturnValue(null);

      expect(await classification.classifySession(baseParams)).toEqual({ outcome: 'skipped', categoryId: null });
    });

    it('ensures category embeddings are fresh, embeds the session, and commits the best match', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.8 });
      mockCentroid.commitAutoClassification.mockReturnValue('cat-1');

      const result = await classification.classifySession(baseParams);

      expect(mockCentroid.ensureCategoryEmbeddings).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'api:text-embedding-3-small' }),
      );
      expect(mockCentroid.getActiveClassifiableCategories).toHaveBeenCalledWith('api:text-embedding-3-small');
      expect(mockEmbedTextsApi).toHaveBeenCalledWith(['hi|hello'], expect.anything());
      expect(mockCentroid.commitAutoClassification).toHaveBeenCalledWith('s1', 'cat-1');
      expect(mockCentroid.foldSessionIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', expect.any(Float32Array));
      expect(result).toEqual({ outcome: 'classified', categoryId: 'cat-1', score: 0.8, runnerUp: undefined });
      // The session's category changed: both lists went stale.
      expect(mockNotifyChanged).toHaveBeenCalledWith('sessions');
      expect(mockNotifyChanged).toHaveBeenCalledWith('categories');
    });

    it('does not broadcast when the commit lost the race (a manual move won)', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.8 });
      mockCentroid.commitAutoClassification.mockReturnValue(null);

      const result = await classification.classifySession(baseParams);

      expect(result.outcome).toBe('skipped');
      expect(mockNotifyChanged).not.toHaveBeenCalled();
    });

    it('Local mode resolves to embedTextsLocal and the "local:<id>:<dtype>" key', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.8 });
      mockCentroid.commitAutoClassification.mockReturnValue('cat-1');

      mockSettings.embeddingsProvider = 'local';
      await classification.classifySession(baseParams);

      expect(mockEmbedTextsLocal).toHaveBeenCalled();
      expect(mockEmbedTextsApi).not.toHaveBeenCalled();
      expect(mockCentroid.getActiveClassifiableCategories).toHaveBeenCalledWith('local:Xenova/multilingual-e5-small:q8');
    });

    it('forwards matchThreshold to pickBestCategory', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue(null);

      mockSettings.matchThreshold = 0.7;
      await classification.classifySession(baseParams);

      expect(mockPickBestCategory).toHaveBeenCalledWith(expect.any(Float32Array), expect.anything(), 0.7, undefined);
    });

    it('no category clears the floor+margin bar → outcome "no-match"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue(null);

      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'no-match', categoryId: null });
      expect(mockCentroid.commitAutoClassification).not.toHaveBeenCalled();
    });

    it('a match that loses the race (commit returns null) reports "skipped", not "classified"', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockPickBestCategory.mockReturnValue({ categoryId: 'cat-1', score: 0.9 });
      mockCentroid.commitAutoClassification.mockReturnValue(null);

      const result = await classification.classifySession(baseParams);

      expect(result).toEqual({ outcome: 'skipped', categoryId: null, score: 0.9, runnerUp: undefined });
      expect(mockCentroid.foldSessionIntoCategoryCentroid).not.toHaveBeenCalled();
    });

    it('never throws — a bad/unreachable embeddings backend is caught and reported as skipped', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockEmbedTextsApi.mockRejectedValueOnce(new Error('network down'));

      await expect(classification.classifySession(baseParams)).resolves.toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockLogError).toHaveBeenCalledWith('categor:classifySession failed:', expect.any(Error));
    });

    it('surfaces a timed-out (hung) embeddings worker as skipped — the recognisable timeout error is caught like any other embeddings failure', async () => {
      mockDb.getSession.mockReturnValue({ id: 's1', categoryId: null, name: 'S', model: 'gpt-4', systemPrompt: '', pinned: false, createdAt: 1, updatedAt: 1 });
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockEmbedTextsApi.mockRejectedValueOnce(new EmbeddingsTimeoutError('Embeddings worker timed out — restarted'));

      await expect(classification.classifySession(baseParams)).resolves.toEqual({ outcome: 'skipped', categoryId: null });
      expect(mockLogError).toHaveBeenCalledWith('categor:classifySession failed:', expect.any(Error));
    });
  });

  describe('classifyAllSessions', () => {
    it('returns a zero summary with no db/network work when embeddings are not configured', async () => {
      mockSettings.embeddingsModel = undefined;

      const result = await classification.classifyAllSessions(undefined);

      expect(result).toEqual({ checked: 0, assigned: 0 });
      expect(mockCentroid.getUnassignedSessionsForClassification).not.toHaveBeenCalled();
    });

    it('returns a zero summary with no db/network work when autoClassifyEnabled is false — the master switch is off', async () => {
      mockSettings.autoClassifyEnabled = false;
      const result = await classification.classifyAllSessions(undefined);

      expect(result).toEqual({ checked: 0, assigned: 0 });
      expect(mockCentroid.getUnassignedSessionsForClassification).not.toHaveBeenCalled();
    });

    it('assigns every unassigned session to its own best-matching category, across ALL active categories at once', async () => {
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([
        { id: 'cat-1', embedding: new Float32Array([1, 0, 0]) },
        { id: 'cat-2', embedding: new Float32Array([0, 1, 0]) },
      ]);
      mockCentroid.getUnassignedSessionsForClassification.mockReturnValue([
        { id: 's1', userMsg: 'a', aiMsg: 'b' },
        { id: 's2', userMsg: 'c', aiMsg: 'd' },
      ]);
      mockPickBestCategory
        .mockReturnValueOnce({ categoryId: 'cat-1', score: 0.9 }) // s1 → cat-1
        .mockReturnValueOnce({ categoryId: 'cat-2', score: 0.9 }); // s2 → cat-2
      mockCentroid.commitAutoClassifications.mockReturnValue(['s1', 's2']);

      const result = await classification.classifyAllSessions(25);

      expect(mockCentroid.commitAutoClassifications).toHaveBeenCalledWith([
        { sessionId: 's1', categoryId: 'cat-1' },
        { sessionId: 's2', categoryId: 'cat-2' },
      ]);
      // One batched fold call per category, not one per session.
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledTimes(2);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledWith('cat-1', [expect.any(Float32Array)]);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).toHaveBeenCalledWith('cat-2', [expect.any(Float32Array)]);
      expect(result).toEqual({ checked: 2, assigned: 2 });
      expect(mockNotifyChanged).toHaveBeenCalledWith('sessions');
      expect(mockNotifyChanged).toHaveBeenCalledWith('categories');
    });

    it('a session with no match among any active category is neither committed nor folded', async () => {
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockCentroid.getUnassignedSessionsForClassification.mockReturnValue([{ id: 's1', userMsg: 'a', aiMsg: 'b' }]);
      mockPickBestCategory.mockReturnValue(null);
      mockCentroid.commitAutoClassifications.mockReturnValue([]);

      const result = await classification.classifyAllSessions(undefined);

      expect(mockCentroid.commitAutoClassifications).toHaveBeenCalledWith([]);
      expect(mockCentroid.foldSessionsIntoCategoryCentroid).not.toHaveBeenCalled();
      expect(result).toEqual({ checked: 1, assigned: 0 });
    });

    it('reports a timed-out (hung) embeddings worker as the skipped batch { checked, assigned: 0 } instead of throwing', async () => {
      mockSettings.embeddingsProvider = 'local';
      mockCentroid.getActiveClassifiableCategories.mockReturnValue([{ id: 'cat-1', embedding: new Float32Array([1, 0, 0]) }]);
      mockCentroid.getUnassignedSessionsForClassification.mockReturnValue([
        { id: 's1', userMsg: 'a', aiMsg: 'b' },
        { id: 's2', userMsg: 'c', aiMsg: 'd' },
      ]);
      mockEmbedTextsLocal.mockRejectedValueOnce(new EmbeddingsTimeoutError('Embeddings worker timed out — restarted'));

      const result = await classification.classifyAllSessions(undefined);

      expect(result).toEqual({ checked: 2, assigned: 0 });
      expect(mockLogError).toHaveBeenCalledWith('categor:classifyAllSessions failed:', expect.any(Error));
      expect(mockCentroid.commitAutoClassifications).not.toHaveBeenCalled();
      expect(mockNotifyChanged).not.toHaveBeenCalled();
    });

    it('rethrows unexpected errors (the IPC context is applied by wrapIpc)', async () => {
      mockCentroid.getActiveClassifiableCategories.mockImplementation(() => {
        throw new Error('boom');
      });

      await expect(classification.classifyAllSessions(undefined)).rejects.toThrow('boom');
    });
  });

  describe('refreshCentroids', () => {
    it('resolves the embeddings backend and ensures every stale category is refreshed', async () => {
      mockSettings.embeddingsProvider = 'local';
      await classification.refreshCentroids();

      expect(mockCentroid.ensureCategoryEmbeddings).toHaveBeenCalledWith(expect.objectContaining({ key: 'local:Xenova/multilingual-e5-small:q8' }));
    });

    it('no-ops when the embeddings backend cannot be resolved (e.g. the model is not downloaded)', async () => {
      mockIsModelDownloaded.mockReturnValue(false);

      mockSettings.embeddingsProvider = 'local';
      await classification.refreshCentroids();

      expect(mockCentroid.ensureCategoryEmbeddings).not.toHaveBeenCalled();
    });

    it('swallows an unexpected error instead of rejecting — this is a fire-and-forget call from the renderer', async () => {
      mockCentroid.ensureCategoryEmbeddings.mockRejectedValue(new Error('boom'));

      mockSettings.embeddingsProvider = 'local';
      await expect(classification.refreshCentroids()).resolves.toBeUndefined();
      expect(mockLogError).toHaveBeenCalledWith('categor:refreshCentroids failed:', expect.any(Error));
    });
  });

  describe('calibrateMatching', () => {
    it('resolves the embeddings backend and delegates to runCalibration with the floor/margin defaults applied', async () => {
      mockRunCalibration.mockResolvedValue({ eligible: false });

      const result = await classification.calibrateMatching();

      expect(mockRunCalibration).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'api:text-embedding-3-small' }),
        expect.any(Number),
        expect.any(Number),
      );
      expect(result).toEqual({ eligible: false });
    });

    it('returns { eligible: false } without calling runCalibration when no embeddings backend resolves', async () => {
      mockIsModelDownloaded.mockReturnValue(false);

      mockSettings.embeddingsProvider = 'local';
      const result = await classification.calibrateMatching();

      expect(mockRunCalibration).not.toHaveBeenCalled();
      expect(result).toEqual({ eligible: false });
    });
  });
});

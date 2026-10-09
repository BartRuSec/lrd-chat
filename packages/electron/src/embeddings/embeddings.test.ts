import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EmbeddingsConfig } from '../types.js';

const mockEmbedTextsApi = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockEmbedTextsLocal = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array([1, 0, 0])));
const mockIsModelDownloaded = vi.fn(() => true);

vi.mock('./embeddings.api.js', () => ({
  embedTexts: mockEmbedTextsApi,
}));

vi.mock('./embeddings.local.js', () => ({
  embedTextsLocal: mockEmbedTextsLocal,
  isModelDownloaded: mockIsModelDownloaded,
  requestDownload: vi.fn(),
  deleteModel: vi.fn(),
  shutdown: vi.fn(),
}));

const { resolveEmbeddings } = await import('./embeddings.js');

const API_CONFIG: EmbeddingsConfig = {
  embeddingsProvider: 'api',
  apiEndpoint: 'http://localhost:8000/v1',
  apiKey: undefined,
  apiType: 'openai',
  embeddingsModel: 'text-embedding-3-small',
};

const LOCAL_CONFIG: EmbeddingsConfig = {
  embeddingsProvider: 'local',
  localEmbeddingsModelId: 'Xenova/multilingual-e5-small',
};

describe('resolveEmbeddings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsModelDownloaded.mockReturnValue(true);
  });

  it('API mode resolves to embedTexts and an "api:<model>" key', async () => {
    const resolved = resolveEmbeddings(API_CONFIG);
    expect(resolved?.key).toBe('api:text-embedding-3-small');
    await resolved?.embed(['hello']);
    expect(mockEmbedTextsApi).toHaveBeenCalledWith(['hello'], expect.objectContaining({ model: 'text-embedding-3-small' }));
    expect(mockEmbedTextsLocal).not.toHaveBeenCalled();
  });

  it('Local mode resolves to embedTextsLocal and a "local:<id>:<dtype>" key', async () => {
    const resolved = resolveEmbeddings(LOCAL_CONFIG);
    expect(resolved?.key).toBe('local:Xenova/multilingual-e5-small:q8');
    await resolved?.embed(['hello']);
    expect(mockEmbedTextsLocal).toHaveBeenCalledWith(['hello'], 'Xenova/multilingual-e5-small');
    expect(mockEmbedTextsApi).not.toHaveBeenCalled();
  });

  it('defaults to local when embeddingsProvider is omitted', () => {
    const resolved = resolveEmbeddings({ localEmbeddingsModelId: 'Xenova/multilingual-e5-small' });
    expect(resolved?.key).toBe('local:Xenova/multilingual-e5-small:q8');
  });

  it('returns null for Local mode when no model id is configured', () => {
    expect(resolveEmbeddings({ embeddingsProvider: 'local' })).toBeNull();
  });

  it('returns null for Local mode when the model is not downloaded', () => {
    mockIsModelDownloaded.mockReturnValue(false);
    expect(resolveEmbeddings(LOCAL_CONFIG)).toBeNull();
  });

  it('returns null for API mode when apiType is not openai (Anthropic has no embeddings endpoint)', () => {
    expect(resolveEmbeddings({ ...API_CONFIG, apiType: 'anthropic' })).toBeNull();
  });

  it('returns null for API mode when no model is configured', () => {
    expect(resolveEmbeddings({ ...API_CONFIG, embeddingsModel: undefined })).toBeNull();
    expect(resolveEmbeddings({ ...API_CONFIG, embeddingsModel: '  ' })).toBeNull();
  });

  it('returns null for API mode when no apiEndpoint is configured', () => {
    expect(resolveEmbeddings({ ...API_CONFIG, apiEndpoint: '' })).toBeNull();
  });
});

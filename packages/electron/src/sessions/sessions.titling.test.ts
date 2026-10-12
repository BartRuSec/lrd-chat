import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';

/**
 * Same model-swap infrastructure as `ai/ai.ts`'s own tests (`ipc/ipc.registry.test.ts`)
 * — duplicated per this repo's existing test-setup convention rather than
 * shared (see `db/migrations/0003-mcp-servers-config-json.test.ts`'s
 * comment on the `node:sqlite` shim for the same reasoning).
 */
let currentOpenAIModel: MockLanguageModelV4;
let currentAnthropicModel: MockLanguageModelV4;
const createOpenAICompatibleMock = vi.fn((_options: unknown) => () => currentOpenAIModel);
const createAnthropicMock = vi.fn((_options: unknown) => () => currentAnthropicModel);

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: (options: unknown) => createOpenAICompatibleMock(options),
}));
vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: (options: unknown) => createAnthropicMock(options),
}));

// Connection/model settings are main-process-owned — the module reads them
// from the settings store. The mock is mutated per-test (the `mock` prefix
// is required for vi.mock factory hoisting).
const mockSettings = {
  apiEndpoint: 'http://localhost:8000/v1',
  selectedModel: 'gpt-4',
  systemPrompt: undefined as string | undefined,
  temperature: undefined as number | undefined,
  maxTokens: 4096,
  apiKey: undefined as string | undefined,
  apiType: 'openai' as 'openai' | 'anthropic',
};

vi.mock('../settings/settings.js', () => ({
  getSettings: () => mockSettings,
}));

// `sessions.titling.ts` logs failures through the F3.6 module logger (not
// `console`) — stub it so the "the failure is logged" assertion targets the
// logger's `error` call.
const mockLogError = vi.fn();
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: mockLogError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() })),
}));

const ZERO_USAGE = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

/** A non-streaming `doGenerate` result — `generateSessionTitle` uses `generateText`, not `streamText`. */
const modelWithGeneratedText = (text: string): MockLanguageModelV4 =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: ZERO_USAGE,
      warnings: [],
    }),
  });

const { generateSessionTitle, generateHeuristicTitle } = await import('./sessions.titling.js');

describe('generateSessionTitle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
    mockSettings.apiEndpoint = 'http://localhost:8000/v1';
    mockSettings.selectedModel = 'gpt-4';
    mockSettings.systemPrompt = undefined;
    mockSettings.temperature = undefined;
    mockSettings.maxTokens = 4096;
    mockSettings.apiKey = undefined;
    mockSettings.apiType = 'openai';
  });

  it('resolves the same way ai:stream does and disables reasoning via providerOptions', async () => {
    currentOpenAIModel = modelWithGeneratedText('My Title');

    mockSettings.apiEndpoint = 'http://custom-endpoint:9000/v1';
    mockSettings.apiKey = 'secret-key';

    const title = await generateSessionTitle({ userMessage: 'Hello there', aiResponse: '' });

    expect(title).toBe('My Title');
    expect(createOpenAICompatibleMock).toHaveBeenCalledWith(expect.objectContaining({ baseURL: 'http://custom-endpoint:9000/v1', apiKey: 'secret-key' }));
    const call = currentOpenAIModel.doGenerateCalls[0];
    expect(call.temperature).toBe(0.3);
    expect(call.maxOutputTokens).toBe(4096);
    // The OpenAI-compatible reasoning-off convention, forwarded verbatim via
    // providerOptions under the provider's own configured name ('lrd-chat'),
    // camelCased per @ai-sdk/openai-compatible's key resolution.
    expect(call.providerOptions).toEqual({ lrdChat: { enable_thinking: false } });
  });

  it('cleans up raw model output (markdown/fences/length) via extractTitle', async () => {
    currentOpenAIModel = modelWithGeneratedText('# "A very, very long title that goes on and on past the one hundred and twenty five character cap for sure this time honestly"...');
    const title = await generateSessionTitle({ userMessage: 'hi', aiResponse: '' });
    expect(title.length).toBeLessThanOrEqual(125);
    expect(title.startsWith('#')).toBe(false);
  });

  it('(anthropic): resolves via generateText, disables thinking via providerOptions', async () => {
    currentAnthropicModel = modelWithGeneratedText('My Title');

    mockSettings.apiEndpoint = 'http://custom-endpoint:9000/v1';
    mockSettings.selectedModel = 'claude-3';
    mockSettings.systemPrompt = 'You are terse';
    mockSettings.apiKey = 'sk-ant-key';
    mockSettings.apiType = 'anthropic';

    const title = await generateSessionTitle({ userMessage: 'Hello there', aiResponse: '' });

    expect(title).toBe('My Title');
    expect(createAnthropicMock).toHaveBeenCalledWith(expect.objectContaining({ baseURL: 'http://custom-endpoint:9000/v1', apiKey: 'sk-ant-key' }));
    const call = currentAnthropicModel.doGenerateCalls[0];
    expect(call.maxOutputTokens).toBe(4096);
    expect(call.providerOptions).toEqual({ anthropic: { thinking: { type: 'disabled' } } });
  });

  it('propagates a generation failure instead of swallowing it', async () => {
    currentOpenAIModel = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('backend exploded');
      },
    });

    await expect(
      generateSessionTitle({ userMessage: 'hi', aiResponse: '' }),
    ).rejects.toThrow('backend exploded');
    expect(mockLogError).toHaveBeenCalledWith('Title generation failed:', expect.any(Error));
  });
});

describe('generateHeuristicTitle (language-agnostic heuristic on the user message)', () => {
  it('keeps the first words of a question', () => {
    const title = generateHeuristicTitle('How do I configure nginx server?');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('nginx');
  });

  it('keeps the first words of an imperative command', () => {
    const title = generateHeuristicTitle('Write a bash script for backups');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('bash');
  });

  it('falls back to the first meaningful phrase of a general message', () => {
    const title = generateHeuristicTitle('Best way to cook pasta');
    expect(title).not.toBe('New Chat');
    expect(title.toLowerCase()).toContain('pasta');
  });

  it('returns "New Chat" when nothing is extractable', () => {
    expect(generateHeuristicTitle('hi')).toBe('New Chat');
    expect(generateHeuristicTitle('Tell me about it')).not.toBe('');
  });

  it('returns "New Chat" for generic labels', () => {
    for (const generic of ['help', 'hello', 'hey', 'chat']) {
      expect(generateHeuristicTitle(generic)).toBe('New Chat');
    }
  });

  it('truncates long titles to 45 characters', () => {
    const title = generateHeuristicTitle('Configuration management automation orchestration infrastructure deployment');
    expect(title.length).toBeLessThanOrEqual(45);
  });
});

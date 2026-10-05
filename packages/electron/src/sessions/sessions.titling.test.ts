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

const { generateSessionTitle } = await import('./sessions.titling.js');

describe('generateSessionTitle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
  });

  it('resolves the same way ai:stream does and disables reasoning via providerOptions', async () => {
    currentOpenAIModel = modelWithGeneratedText('My Title');

    const title = await generateSessionTitle({ userMessage: 'Hello there', aiResponse: '', apiEndpoint: 'http://custom-endpoint:9000/v1', model: 'gpt-4', apiKey: 'secret-key' });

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
    const title = await generateSessionTitle({ userMessage: 'hi', aiResponse: '', apiEndpoint: 'http://localhost:8000/v1', model: 'gpt-4' });
    expect(title.length).toBeLessThanOrEqual(125);
    expect(title.startsWith('#')).toBe(false);
  });

  it('(anthropic): resolves via generateText, disables thinking via providerOptions', async () => {
    currentAnthropicModel = modelWithGeneratedText('My Title');

    const title = await generateSessionTitle({
      userMessage: 'Hello there',
      aiResponse: '',
      apiEndpoint: 'http://custom-endpoint:9000/v1',
      model: 'claude-3',
      systemPrompt: 'You are terse',
      apiKey: 'sk-ant-key',
      apiType: 'anthropic',
    });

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
      generateSessionTitle({ userMessage: 'hi', aiResponse: '', apiEndpoint: 'http://localhost:8000/v1', model: 'gpt-4' }),
    ).rejects.toThrow('backend exploded');
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import type { Message } from '../types.js';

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
  contextTokens: 8192 as number | undefined,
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

const { generateSessionTitle, generateHeuristicTitle, buildTitleTranscript } = await import('./sessions.titling.js');

const msg = (role: Message['role'], content: string, extra: Partial<Message> = {}): Message =>
  ({ id: crypto.randomUUID(), sessionId: 's1', role, content, createdAt: 1, ...extra }) as Message;
const initial = (...messages: Message[]) => ({ messages, mode: 'initial' as const });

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
    mockSettings.contextTokens = 8192;
    mockSettings.apiKey = undefined;
    mockSettings.apiType = 'openai';
  });

  it('resolves the same way ai:stream does and disables reasoning via providerOptions', async () => {
    currentOpenAIModel = modelWithGeneratedText('My Title');

    mockSettings.apiEndpoint = 'http://custom-endpoint:9000/v1';
    mockSettings.apiKey = 'secret-key';

    const title = await generateSessionTitle(initial(msg('user', 'Hello there')));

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
    const title = await generateSessionTitle(initial(msg('user', 'hi')));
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

    const title = await generateSessionTitle(initial(msg('user', 'Hello there')));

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
      generateSessionTitle(initial(msg('user', 'hi'))),
    ).rejects.toThrow('backend exploded');
    expect(mockLogError).toHaveBeenCalledWith('Title generation failed:', expect.any(Error));
  });
});

describe('buildTitleTranscript', () => {
  it('includes tool calls and attachments so a tool-only turn still carries signal', () => {
    const transcript = buildTitleTranscript([
      msg('user', 'check this', { attachments: [{ id: 'a', messageId: 'm', filename: 'report.pdf', mimeType: 'application/pdf', size: 1 }] }),
      msg('assistant', '', { toolCalls: [{ callId: 'c', toolName: 'search', serverName: 'jira', status: 'done', result: 'PROJ-12 login bug' }] }),
    ]);
    expect(transcript).toContain('User: check this');
    expect(transcript).toContain('[attachment: report.pdf]');
    expect(transcript).toContain('[tool jira/search — result: PROJ-12 login bug]');
  });

  it('keeps the opening message plus the newest ones that fit, marking the gap', () => {
    const pad = 'x'.repeat(400); // ~100 tokens each
    const transcript = buildTitleTranscript(
      [msg('user', `first ${pad}`), msg('assistant', `old ${pad}`), msg('user', `mid ${pad}`), msg('assistant', `last ${pad}`)],
      260,
    );
    expect(transcript).toContain('User: first');
    expect(transcript).toContain('Assistant: last');
    expect(transcript).not.toContain('old');
    expect(transcript).toContain('earlier messages omitted');
  });

  it('clips a single oversized newest message instead of dropping it', () => {
    const transcript = buildTitleTranscript([msg('user', 'hi'), msg('assistant', 'y'.repeat(10_000))], 200);
    expect(transcript).toContain('Assistant: yyy');
    expect(transcript.length).toBeLessThan(1000);
  });
});

describe('generateSessionTitle — request shape and modes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSettings.systemPrompt = undefined;
    mockSettings.maxTokens = 4096;
    mockSettings.contextTokens = 8192;
  });

  const promptText = (): string => JSON.stringify(currentOpenAIModel.doGenerateCalls[0].prompt);

  it('sends the transcript first and the instruction last, even when the assistant text is empty', async () => {
    currentOpenAIModel = modelWithGeneratedText('Jira login bug');
    await generateSessionTitle(initial(
      msg('user', 'check this'),
      msg('assistant', '', { toolCalls: [{ callId: 'c', toolName: 'search', serverName: 'jira', status: 'done' }] }),
    ));
    const text = promptText();
    expect(text).toContain('jira/search');
    expect(text.indexOf('check this')).toBeLessThan(text.indexOf('Summarize the chat session above'));
  });

  it('asks for the title in the chat\'s own language', async () => {
    currentOpenAIModel = modelWithGeneratedText('Tytuł');
    await generateSessionTitle(initial(msg('user', 'Jak skonfigurować nginx?')));
    expect(promptText()).toContain('same language as the user');
  });

  it('full mode trims the transcript to the context window', async () => {
    currentOpenAIModel = modelWithGeneratedText('A title');
    mockSettings.contextTokens = 2000;
    mockSettings.maxTokens = 500;
    const pad = 'z'.repeat(2000); // ~500 tokens apiece
    const messages = Array.from({ length: 20 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `m${i} ${pad}`));
    await generateSessionTitle({ messages, mode: 'full' });
    const text = promptText();
    expect(text).toContain('m0 ');
    expect(text).toContain('m19 ');
    expect(text).not.toContain('m10 ');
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

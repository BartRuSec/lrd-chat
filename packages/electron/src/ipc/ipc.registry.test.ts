import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mcpToolCallLimitMessage } from '@lrd-chat/shared/constants';
import { answerText, type TurnState } from '@lrd-chat/shared/turn';
import type { StreamEnvelope, StreamEvent } from '@lrd-chat/shared/stream';
import { STREAM_EVENT_CHANNEL } from '@lrd-chat/shared/stream';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';

/**
 * `ipc/ipc.registry.ts`'s whole production surface boils down to one call —
 * `registerAllHandlers()` — so this is the one test file for it. Three
 * concerns, one per top-level `describe` group below:
 * - AI streaming/generateTitle (the bulk of this file — real integration
 *   tests driving `streamText`'s actual multi-step tool loop).
 * - The categories centroid-rebuild-broadcast wiring.
 * - The embeddings `embed:downloadModel` worker-bridge wiring.
 * `ai:testConnection` (and the `getModels` probe behind `ai:connectionState`) have no SDK equivalent and stay plain
 * HTTP — their real behavior is covered in `ai/ai.probes.test.ts`, not here.
 */

let tmpDir: string;

const mockIpcMain = {
  on: vi.fn(),
  handle: vi.fn(),
};

/**
 * Stable sentinel object for the sender-frame check in `ipc.registry.ts`.
 * A "trusted" test event has `senderFrame === sender.mainFrame` (both point
 * to this same object), mirroring what Electron 43 provides in production.
 */
const TRUSTED_FRAME = {};

/** Creates a trusted IPC event for test use (satisfies `isTrustedSenderFrame`). */
const trustedEvent = () => ({
  sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false },
  senderFrame: TRUSTED_FRAME,
});

const mockMcpManager = {
  getLlmToolsBundle: vi.fn(),
  callTool: vi.fn(),
  getToolCallLimits: vi.fn(),
};

const mockGenerateSessionTitle = vi.fn();
const mockOnStatusChange = vi.fn((_listener: (pendingCount: number) => void) => () => {});
const mockGetAllWindows = vi.fn(() => [] as Array<{ webContents: { send: ReturnType<typeof vi.fn> } }>);

/** Same fake-worker shape as `embeddings/embeddings.local.test.ts` — needed only for the
 *  `embed:downloadModel` test, which exercises the real worker bridge end-to-end through the
 *  registered handler. */
interface FakeWorker {
  postMessage: ReturnType<typeof vi.fn>;
  kill: ReturnType<typeof vi.fn>;
  on: (event: string, cb: (...args: unknown[]) => void) => void;
  emit: (event: string, ...args: unknown[]) => void;
}
let fakeWorkers: FakeWorker[] = [];
const createFakeWorker = (): FakeWorker => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    postMessage: vi.fn(),
    kill: vi.fn(),
    on(event, cb) {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
    emit(event, ...args) {
      for (const cb of listeners.get(event) ?? []) cb(...args);
    },
  };
};
const mockFork = vi.fn((_modulePath: string) => {
  const w = createFakeWorker();
  fakeWorkers.push(w);
  return w;
});

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
  BrowserWindow: { getAllWindows: mockGetAllWindows },
  app: { getPath: vi.fn(() => tmpDir) },
  utilityProcess: { fork: mockFork },
}));

// The stream handler logs through the F3.6 module logger (not `console`) —
// stub it so the "the failure is logged" assertions target `error` calls.
const mockLogError = vi.fn();
const mockLogWarn = vi.fn();
const mockWriteLog = vi.fn();
vi.mock('../logging/logging.js', () => ({
  createLogger: vi.fn(() => ({ error: mockLogError, warn: mockLogWarn, info: vi.fn(), debug: vi.fn() })),
  // `LOG_EVENTS` is exported from the (mocked) logging module — the registry
  // loop registers its `log:write` handler. This file only verifies the
  // wiring (the loop dispatches the payload to the module handler), so the
  // handler is spied via `mockWriteLog` rather than the real winston logger
  // (that redacting-write behavior is covered in `logging/logging.test.ts`).
  LOG_EVENTS: [{ channel: 'log:write', handler: (entry: unknown) => mockWriteLog(entry) }],
}));

vi.mock('../mcp/mcp.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../mcp/mcp.js')>();
  return { ...actual, mcpManager: mockMcpManager };
});

// `generateSessionTitle`'s own behavior (title generation, extractTitle
// cleanup) is unit-tested directly in `sessions/sessions.titling.test.ts` —
// this file only verifies the IPC layer delegates to it. `SESSION_EVENTS` is
// mocked to an empty array — `registerAllHandlers` always touches it (via
// `registerSimpleHandlers`), but no test here exercises `session:*` channels.
vi.mock('../sessions/sessions.js', () => ({
  generateSessionTitle: mockGenerateSessionTitle,
  SESSION_EVENTS: [],
  SESSION_AI_EVENTS: [{ channel: 'ai:generateTitle', handler: mockGenerateSessionTitle }],
}));

// Settlement persistence + post-turn work are unit-tested in `turns/*.test.ts`;
// here only the wiring matters: the handler runs them for every turn, and
// `settled` goes out strictly after persistence.
const mockPersistSettledTurn = vi.fn();
vi.mock('../turns/turns.persist.js', () => ({
  persistSettledTurn: (turn: unknown) => mockPersistSettledTurn(turn),
}));
const mockRunPostTurnWork = vi.fn().mockResolvedValue(undefined);
vi.mock('../turns/turns.post.js', () => ({
  runPostTurnWork: (...args: unknown[]) => mockRunPostTurnWork(...args),
}));

// Mocked away so the categories describe block below can control the
// centroid-rebuild broadcast directly, without a real category/classifier
// round-trip. `registerAllHandlers` always touches these too (via
// `registerCategoryHandlers`), regardless of which describe block is running.
vi.mock('../categories/categories.js', () => ({ CATEGORY_EVENTS: [] }));
vi.mock('../classification/classification.js', () => ({
  CLASSIFICATION_CATEGORY_EVENTS: [],
  centroidRebuildScheduler: { onStatusChange: mockOnStatusChange },
}));

// `embeddings/embeddings.js` is deliberately left UNMOCKED — the embeddings
// describe block below exercises the real local-model lookup and worker
// bridge end-to-end (only `utilityProcess.fork`/`app.getPath`, above, are
// faked), same as it did as its own file before this merge.

/**
 * The streaming path no longer talks to `fetch` directly — `@ai-sdk/openai-
 * compatible` / `@ai-sdk/anthropic` own that now. Tests instead swap in a
 * `MockLanguageModelV4` (from `ai/test`) as the model `buildLanguageModel`
 * resolves to, and drive `streamText`'s real multi-step tool loop against it.
 * This is a better test than before: it exercises the actual `ai` SDK step
 * loop, not a hand-rolled one.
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

/** Spies on the real `streamText` (still calling through) so a test can assert on its top-level call options — `doStreamCalls` only sees what the SDK forwards to the model, not what `ai.ts` itself passed in (e.g. `timeout`, which the SDK consumes itself). */
const streamTextSpy = vi.fn();
vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return { ...actual, streamText: (options: Parameters<typeof actual.streamText>[0]) => { streamTextSpy(options); return actual.streamText(options); } };
});

// Connection/generation settings are main-process-owned — `runStreamTurn`
// reads them from the settings store, not from the stream payload. The
// mock is mutated per-test (the `mock` prefix is required for vi.mock
// factory hoisting).
// The connection state is main-process-owned — mock it so the
// stream-error re-check (and the `ai:connectionState`/`ai:checkConnection`
// channels the registry registers from it) never reaches fetch.
const mockRefreshConnectionState = vi.fn().mockResolvedValue(undefined);
const mockGetConnectionState = vi.fn(() => ({ status: 'disconnected' as const, models: [] as Array<{ id: string; name: string; ownedBy: string }> }));
const mockCheckConnection = vi.fn(async () => ({ status: 'disconnected' as const, models: [] as Array<{ id: string; name: string; ownedBy: string }> }));
vi.mock('../ai/ai.connection.js', () => ({
  refreshConnectionState: () => mockRefreshConnectionState(),
  getConnectionState: () => mockGetConnectionState(),
  checkConnection: () => mockCheckConnection(),
}));

const mockSettings = {
  apiEndpoint: 'http://localhost:8000/v1',
  temperature: undefined as number | undefined,
  maxTokens: undefined as number | undefined,
  selectedModel: 'test-model',
  apiKey: undefined as string | undefined,
  apiType: 'openai' as 'openai' | 'anthropic',
};

// `getSettings` can be made to throw — to exercise the `ai:stream` handler's
// backstop for an error that escapes `runStreamTurn`'s OWN try/catch (the
// settings read happens before that try block). The `mock` prefix is required
// for vi.mock factory hoisting.
let mockGetSettingsShouldThrow = false;
vi.mock('../settings/settings.js', () => ({
  getSettings: () => {
    if (mockGetSettingsShouldThrow) throw new Error('settings store is wedged');
    return mockSettings;
  },
  // No settings:* channel is exercised in this file — the registry just
  // spreads the array into registerSimpleHandlers.
  SETTINGS_EVENTS: [],
}));

const resetMockSettings = () => {
  mockGetSettingsShouldThrow = false;
  mockSettings.apiEndpoint = 'http://localhost:8000/v1';
  mockSettings.temperature = undefined;
  mockSettings.maxTokens = undefined;
  mockSettings.selectedModel = 'test-model';
  mockSettings.apiKey = undefined;
  mockSettings.apiType = 'openai';
};

vi.stubGlobal('fetch', vi.fn());

const { registerAllHandlers, registerEvents } = await import('./ipc.registry.js');
const { computeTurnRoundBudget, toModelMessages, buildLanguageModel, abortAllTurns } = await import('../ai/ai.js');
const { isModelDownloaded } = await import('../embeddings/embeddings.js');

/**
 * Everything now travels on ONE channel, so tests read the emitted
 * `StreamEvent`s rather than filtering a handful of channel names.
 */
type SendSpy = { mock: { calls: unknown[][] } };

const emittedEnvelopes = (send: SendSpy): StreamEnvelope[] =>
  send.mock.calls.filter((c) => c[0] === STREAM_EVENT_CHANNEL).map((c) => c[1] as StreamEnvelope);

const emittedEvents = (send: SendSpy): StreamEvent[] => emittedEnvelopes(send).map((e) => e.event);

const eventsOfType = <T extends StreamEvent['type']>(
  send: SendSpy,
  type: T,
): Array<Extract<StreamEvent, { type: T }>> =>
  emittedEvents(send).filter((e): e is Extract<StreamEvent, { type: T }> => e.type === type);

/** Default: no MCP servers connected — byte-identical pre-MCP behavior. */
const resetMcpMocks = () => {
  mockMcpManager.getLlmToolsBundle.mockReturnValue({ tools: [], toolToServer: new Map() });
  mockMcpManager.callTool.mockResolvedValue('tool result');
  mockMcpManager.getToolCallLimits.mockReturnValue(new Map());
};

// ── LanguageModelV4 stream-part builders (provider wire shape, not the
// higher-level UIMessage/TextStreamPart shape `fullStream` exposes to us) ──

const ZERO_USAGE = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

type V4Part = Record<string, unknown>;

const textDelta = (text: string, id = 't1'): V4Part[] => [
  { type: 'text-start', id },
  { type: 'text-delta', id, delta: text },
  { type: 'text-end', id },
];

const reasoningDelta = (text: string, id = 'r1'): V4Part[] => [
  { type: 'reasoning-start', id },
  { type: 'reasoning-delta', id, delta: text },
  { type: 'reasoning-end', id },
];

const toolCall = (toolCallId: string, toolName: string, input: unknown): V4Part => ({
  type: 'tool-call',
  toolCallId,
  toolName,
  input: JSON.stringify(input),
});

const finish = (finishReason: 'stop' | 'tool-calls' = 'stop'): V4Part => ({
  type: 'finish',
  usage: ZERO_USAGE,
  finishReason: { unified: finishReason, raw: undefined },
});

/** One scripted model round (one `doStream` call = one agentic step). */
const round = (parts: V4Part[], modelId?: string): { stream: ReadableStream<V4Part> } => ({
  stream: convertArrayToReadableStream([
    { type: 'stream-start', warnings: [] },
    ...(modelId ? [{ type: 'response-metadata', modelId }] : []),
    ...parts,
  ]),
});

/**
 * A model that answers with `rounds[0]`, `rounds[1]`, ... one per `doStream`
 * call. `modelId` mirrors what `buildLanguageModel` actually does — the
 * requested model id is baked into the provider's model instance, so
 * `finalStep.response.modelId` naturally reports it when nothing in the
 * stream (a `response-metadata` part) overrides it, exactly like a real
 * provider whose backend stays silent about which model served the request.
 */
const modelWithRounds = (rounds: Array<{ stream: ReadableStream<V4Part> }>, modelId = 'gpt-4'): MockLanguageModelV4 =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new MockLanguageModelV4({ modelId, doStream: rounds as any });

describe('toModelMessages', () => {
  it('converts a plain string history verbatim', () => {
    expect(toModelMessages([
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])).toEqual([
      { role: 'system', content: 'be terse' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ]);
  });

  it('converts a user message with a data-URL image part', () => {
    const result = toModelMessages([
      { role: 'user', content: [{ type: 'text', text: 'describe' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    ]);
    expect(result).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'describe' }, { type: 'file', data: 'AAAA', mediaType: 'image/png' }] },
    ]);
  });

  it('falls back to a URL object for a non-data-URL image part', () => {
    const result = toModelMessages([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/x.png' } }] },
    ]);
    expect(result).toEqual([{ role: 'user', content: [{ type: 'file', data: new URL('https://example.com/x.png'), mediaType: 'image/*' }] }]);
  });

  it('joins a system/assistant parts-content into one string', () => {
    const result = toModelMessages([
      { role: 'system', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
    ]);
    expect(result).toEqual([{ role: 'system', content: 'a\nb' }]);
  });
});

describe('buildLanguageModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
  });

  it('openai path: passes baseURL/apiKey/name through to createOpenAICompatible', () => {
    buildLanguageModel('openai', 'http://localhost:8000/v1/', 'secret', 'gpt-4');
    expect(createOpenAICompatibleMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'lrd-chat', baseURL: 'http://localhost:8000/v1', apiKey: 'secret' }),
    );
  });

  it('anthropic path with an apiKey: passes it through with no fetch override', () => {
    buildLanguageModel('anthropic', 'http://localhost:8000/v1', 'sk-ant-key', 'claude-3');
    expect(createAnthropicMock).toHaveBeenCalledWith(
      expect.objectContaining({ baseURL: 'http://localhost:8000/v1', apiKey: 'sk-ant-key', fetch: undefined }),
    );
  });

  it('anthropic path with NO apiKey: satisfies the SDK with a placeholder and strips it back out via a custom fetch', async () => {
    buildLanguageModel('anthropic', 'http://localhost:8000/v1', undefined, 'claude-3');
    const [options] = createAnthropicMock.mock.calls[0] as [{ apiKey: string; fetch: typeof fetch }];
    expect(options.apiKey).toBeTruthy(); // a non-empty placeholder, never sent as-is
    expect(typeof options.fetch).toBe('function');

    const realFetch = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', realFetch);
    await options.fetch('http://localhost:8000/v1/messages', { headers: { 'x-api-key': options.apiKey, 'content-type': 'application/json' } });

    const [, init] = realFetch.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has('x-api-key')).toBe(false);
  });
});

describe('AI IPC Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    resetMockSettings();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
    registerAllHandlers();
  });

  const getStreamHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => Promise<void>;

  const fakeEvent = () => ({ sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME });

  it('an error that escapes runStreamTurn (a settings-store failure before the stream opens) settles the turn with a single error event — the handler backstop, no double-emit', async () => {
    mockGetSettingsShouldThrow = true;
    const handler = getStreamHandler();
    const event = fakeEvent();
    await handler(event, {
      sessionId: 's-backstop',
      turnId: 't1',
      messages: [{ role: 'user', content: 'Hello' }],
    });

    // `getSettings` threw before the turn's own try/catch could run, so ONLY
    // the handler backstop fired: exactly one error event, no `done`, no second
    // (stream) error.
    const errors = eventsOfType(event.sender.send, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ type: 'error', kind: 'other', raw: 'settings store is wedged' });
    expect(eventsOfType(event.sender.send, 'done')).toHaveLength(0);
    // The failure is logged through the ipc module logger (observability).
    expect(mockLogError).toHaveBeenCalledWith('AI stream handler error:', 'settings store is wedged');
  });

  it('sendMessage handler streams a plain text response', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hello'), ...textDelta(' world'), finish()])]);

    const handler = getStreamHandler();
    const event = fakeEvent();
    mockSettings.temperature = 0.7;
    mockSettings.maxTokens = 1024;
    mockSettings.selectedModel = 'gpt-4';

    await handler(event, {
      sessionId: 's1',
      turnId: 't1',
      messages: [{ role: 'system', content: 'You are helpful' }, { role: 'user', content: 'Hello' }],
    });

    expect(eventsOfType(event.sender.send, 'text-delta').map((e) => e.text)).toEqual(['Hello', ' world']);
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'Hello world' }));

    // temperature/maxTokens actually reach the provider call — a silent drop
    // here would only show up as truncated answers against a real backend.
    expect(currentOpenAIModel.doStreamCalls[0]).toEqual(expect.objectContaining({ temperature: 0.7, maxOutputTokens: 1024 }));
  });

  it('regression: streamText gets the raw per-turn abortSignal and a firstChunkMs timeout — never a whole-turn duration cap', async () => {
    // A real bug this test would have caught: `abortSignal: AbortSignal.any([
    // fetchAbortController.signal, AbortSignal.timeout(STREAM_FETCH_TIMEOUT)])`
    // caps the WHOLE multi-round turn at 60s — any answer that takes longer
    // to finish streaming gets silently killed (no `done`, no `error`; the
    // GUI just spins on "Generating..." forever). The 60s budget belongs
    // ONLY to `timeout: { firstChunkMs }` (time-to-first-byte), never to
    // `abortSignal` — only a user Stop may abort a turn. (The SDK itself
    // internally combines `abortSignal` with its own firstChunkMs timer via
    // `AbortSignal.any` further down — that's correct and out of our hands;
    // what we own and must not regress is what WE pass in here.)
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
    const handler = getStreamHandler();
    const event = fakeEvent();
    await handler(event, { sessionId: 's-signal', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }] });

    expect(streamTextSpy).toHaveBeenCalledTimes(1);
    const options = streamTextSpy.mock.calls[0][0];
    expect(options.timeout).toEqual({ firstChunkMs: 60000 });
    expect(options.abortSignal).toBeInstanceOf(AbortSignal);
    // Never pre-aborted by construction (e.g. an already-expired combined
    // timeout signal) — the existing "abort mid-round"/"abort during a tool
    // call" tests separately cover that a user Stop DOES abort this signal.
    expect(options.abortSignal.aborted).toBe(false);
  });

  it('separates reasoning from content (thinking-start/end around the reasoning phase)', async () => {
    currentOpenAIModel = modelWithRounds([
      round([...reasoningDelta('Let me think...'), ...textDelta('Hello'), ...textDelta(' world'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = fakeEvent();
    await handler(event, {
      sessionId: 's1',
      turnId: 't1',
      messages: [{ role: 'user', content: 'Test' }],
    });

    expect(eventsOfType(event.sender.send, 'thinking-start')).toHaveLength(1);
    expect(eventsOfType(event.sender.send, 'thinking-end')).toHaveLength(1);
    const chunks = eventsOfType(event.sender.send, 'text-delta');
    expect(chunks.map((c) => c.text)).toEqual(['Hello', ' world']);
    expect(eventsOfType(event.sender.send, 'done')[0].content).toBe('Hello world');
  });

  it('ai:stream-done reports the model the backend echoed via response-metadata', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()], 'served-model')]);
    const handler = getStreamHandler();
    const event = fakeEvent();
    mockSettings.selectedModel = 'requested-model';

    await handler(event, {
      sessionId: 's-model-echo',
      turnId: 't1',
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(eventsOfType(event.sender.send, 'done')[0].model).toBe('served-model');
  });

  it('ai:stream-done falls back to the requested model when the backend never overrides it; no model selected → no-model error', async () => {
    // The requested model id is baked into the resolved provider model
    // instance, so a silent backend still reports it via response.modelId —
    // this is what `buildLanguageModel` passes through when nothing in the
    // stream (a `response-metadata` part) says otherwise.
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])], 'requested-model');
    const handler = getStreamHandler();
    const event = fakeEvent();
    mockSettings.selectedModel = 'requested-model';

    await handler(event, {
      sessionId: 's-model-req',
      turnId: 't1',
      messages: [{ role: 'user', content: 'Hi' }],
    });
    expect(eventsOfType(event.sender.send, 'done')[0].model).toBe('requested-model');

    const event2 = fakeEvent();
    mockSettings.selectedModel = '';
    await handler(event2, { sessionId: 's-model-none', turnId: 't2', messages: [{ role: 'user', content: 'Hi' }] });
    expect(eventsOfType(event2.sender.send, 'done')).toHaveLength(0);
    expect(eventsOfType(event2.sender.send, 'error')[0].kind).toBe('no-model');
    expect(mockLogError).toHaveBeenCalledWith('AI stream failed:', expect.anything());
  });

  it('ai:stream keeps the turn running when the sender is destroyed mid-stream — events are dropped, the outcome is still persisted', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), ...textDelta(' world'), finish()])]);
    const handler = getStreamHandler();
    // The sender goes away after the first event lands — a genuine mid-stream
    // close (the window was closed), not a destroyed-from-the-start one.
    let sendCount = 0;
    const event = {
      sender: {
        mainFrame: TRUSTED_FRAME,
        send: vi.fn(() => { sendCount += 1; }),
        isDestroyed: () => sendCount >= 1,
      },
      senderFrame: TRUSTED_FRAME,
    };

    mockSettings.selectedModel = 'gpt-4';
    await handler(event, { sessionId: 's-destroyed', turnId: 't1', messages: [{ role: 'user', content: 'Hello' }] });

    // Only the first event reached the sender; nothing is pushed afterwards...
    expect(event.sender.send).toHaveBeenCalledTimes(1);
    // ...but the turn was NOT aborted: it ran to completion and persisted its
    // full answer, so reopening the window shows it.
    expect(streamTextSpy.mock.calls[0][0].abortSignal.aborted).toBe(false);
    expect(mockPersistSettledTurn).toHaveBeenCalledTimes(1);
    const persisted = mockPersistSettledTurn.mock.calls[0][0] as TurnState;
    expect(persisted).toMatchObject({ sessionId: 's-destroyed', status: 'done' });
    expect(answerText(persisted)).toBe('Hi world');
  });

  it('ai:stream also streams to every other open window — one opened mid-turn follows along; destroyed ones are skipped', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
    const handler = getStreamHandler();
    const event = fakeEvent();
    const otherSend = vi.fn();
    const destroyedSend = vi.fn();
    mockGetAllWindows.mockReturnValue([
      { webContents: { send: otherSend, isDestroyed: () => false } },
      { webContents: { send: destroyedSend, isDestroyed: () => true } },
      { webContents: event.sender }, // the initiating window listed too — must not get duplicates
    ] as never);

    mockSettings.selectedModel = 'gpt-4';
    await handler(event, { sessionId: 's-multi', turnId: 't1', messages: [{ role: 'user', content: 'Hello' }] });
    mockGetAllWindows.mockReturnValue([]);

    expect(destroyedSend).not.toHaveBeenCalled();
    expect(emittedEvents(otherSend).map((e) => e.type)).toEqual(emittedEvents(event.sender.send).map((e) => e.type));
    expect(eventsOfType(otherSend, 'settled')).toEqual([{ type: 'settled', status: 'done' }]);
    expect(eventsOfType(event.sender.send, 'settled')).toHaveLength(1);
  });

  it('ai:stream persists the outcome BEFORE it announces `settled` — the last event of the turn', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
    const handler = getStreamHandler();
    const event = fakeEvent();
    const order: string[] = [];
    mockPersistSettledTurn.mockImplementationOnce(() => { order.push('persist'); });
    event.sender.send.mockImplementation((_channel: string, envelope: StreamEnvelope) => {
      if (envelope.event.type === 'settled') order.push('settled');
    });

    mockSettings.selectedModel = 'gpt-4';
    await handler(event, { sessionId: 's-order', turnId: 't1', messages: [{ role: 'user', content: 'Hello' }] });

    expect(order).toEqual(['persist', 'settled']);
    const events = emittedEvents(event.sender.send);
    expect(events[events.length - 1]).toEqual({ type: 'settled', status: 'done' });
    expect(mockRunPostTurnWork).toHaveBeenCalledWith('s-order', expect.any(Function));
  });

  it('ai:stream settles a Stop as `aborted` (no done/error was reduced) and still persists it', async () => {
    currentOpenAIModel = new MockLanguageModelV4({
      doStream: (() => Promise.resolve({
        stream: new ReadableStream<V4Part>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
          },
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      })) as any,
    });
    const handler = getStreamHandler();
    const event = fakeEvent();
    mockSettings.selectedModel = 'gpt-4';

    const running = handler(event, { sessionId: 's-stop', turnId: 't1', messages: [{ role: 'user', content: 'Hello' }] });
    await vi.waitFor(() => expect(streamTextSpy).toHaveBeenCalled());
    abortAllTurns();
    await running;

    expect(mockPersistSettledTurn.mock.calls[0][0]).toMatchObject({ sessionId: 's-stop', status: 'aborted' });
    expect(eventsOfType(event.sender.send, 'settled')).toEqual([{ type: 'settled', status: 'aborted' }]);
    // A stopped turn is never titled or classified.
    expect(mockRunPostTurnWork).not.toHaveBeenCalled();
  });

  it('a second ai:stream for the same session aborts the previous turn (one turn per session)', async () => {
    // First turn: a model that never finishes — its stream stays open, so the
    // turn remains registered in `activeTurns` (genuinely in-flight).
    currentOpenAIModel = new MockLanguageModelV4({
      doStream: (() => Promise.resolve({
        stream: new ReadableStream<V4Part>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
          },
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      })) as any,
    });

    const handler = getStreamHandler();
    const event1 = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    const firstTurn = handler(event1, { sessionId: 's-same', turnId: 'turn-A', messages: [{ role: 'user', content: 'first' }] });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The first turn's live abort signal — the handle that must stay reachable.
    const firstSignal = streamTextSpy.mock.calls[0][0].abortSignal;
    expect(firstSignal.aborted).toBe(false);

    // Start a second turn for the SAME session. Starting it must abort the
    // previous turn's controller explicitly (the 'one turn per session'
    // invariant) — not silently orphan it via a bare `activeTurns` overwrite.
    currentOpenAIModel = modelWithRounds([round([...textDelta('second'), finish()])]);
    const event2 = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event2, { sessionId: 's-same', turnId: 'turn-B', messages: [{ role: 'user', content: 'second' }] });

    // The previous turn's in-flight request was cancelled (abortable, not orphaned).
    expect(firstSignal.aborted).toBe(true);
    // The first turn never completed — it was superseded, so no `done` on its sender.
    expect(eventsOfType(event1.sender.send, 'done')).toHaveLength(0);

    // The SDK tears the first turn's model stream down when its signal aborts,
    // so the (now-aborted) first turn settles on its own — no manual close needed.
    await firstTurn;
  });

  it('abortAllTurns (the app-quit path) aborts every in-flight turn, in every session', async () => {
    // Two sessions, each with a model whose stream never finishes — both
    // turns remain genuinely in-flight in `activeTurns`.
    const neverFinishes = (): MockLanguageModelV4 =>
      new MockLanguageModelV4({
        doStream: (() => Promise.resolve({
          stream: new ReadableStream<V4Part>({
            start(controller) {
              controller.enqueue({ type: 'stream-start', warnings: [] });
            },
          }),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        })) as any,
      });
    currentOpenAIModel = neverFinishes();

    const handler = getStreamHandler();
    const eventA = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    const eventB = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    const turnA = handler(eventA, { sessionId: 's-a', turnId: 't-a', messages: [{ role: 'user', content: 'a' }] });
    const turnB = handler(eventB, { sessionId: 's-b', turnId: 't-b', messages: [{ role: 'user', content: 'b' }] });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(streamTextSpy).toHaveBeenCalledTimes(2);
    const signalA = streamTextSpy.mock.calls[0][0].abortSignal;
    const signalB = streamTextSpy.mock.calls[1][0].abortSignal;
    expect(signalA.aborted).toBe(false);
    expect(signalB.aborted).toBe(false);

    abortAllTurns();

    // Every controller was aborted — not just one session's.
    expect(signalA.aborted).toBe(true);
    expect(signalB.aborted).toBe(true);

    // The SDK tears each open model stream down when its signal aborts, so
    // both in-flight turns settle on their own — as aborts (no `done`),
    // which is all the GUI needs to know to stop generating.
    await turnA;
    await turnB;
    expect(eventsOfType(eventA.sender.send, 'done')).toHaveLength(0);
    expect(eventsOfType(eventB.sender.send, 'done')).toHaveLength(0);
  });

  it('a non-abort stream error triggers a connection re-check (fire-and-forget)', async () => {
    // The backend died mid-session — the stream errors out and the main
    // process re-probes connectivity (the GUI observes it via the `models`
    // broadcast once the check settles).
    currentOpenAIModel = new MockLanguageModelV4({
      doStream: (() => Promise.resolve({
        stream: new ReadableStream<V4Part>({
          start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.error(new Error('backend down'));
          },
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      })) as any,
    });

    const handler = getStreamHandler();
    const event = fakeEvent();

    await handler(event, {
      sessionId: 's-recheck',
      turnId: 't1',
      messages: [{ role: 'user', content: 'Hi' }],
    });

    expect(eventsOfType(event.sender.send, 'error')).toHaveLength(1);
    expect(mockRefreshConnectionState).toHaveBeenCalledTimes(1);
    expect(mockLogError).toHaveBeenCalledWith('AI stream failed:', expect.anything());
  });

  it('ai:generateTitle delegates to sessions.generateSessionTitle', async () => {
    mockGenerateSessionTitle.mockResolvedValue('My Title');
    const handler = mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:generateTitle')?.[1];
    const params = { userMessage: 'hi', aiResponse: 'hello' };

    const title = await handler(fakeEvent(), params);

    expect(mockGenerateSessionTitle).toHaveBeenCalledWith(params);
    expect(title).toBe('My Title');
  });
});

describe('AI IPC Handlers — Anthropic apiType', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    resetMockSettings();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
    registerAllHandlers();
  });

  const getStreamHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => Promise<void>;

  it('Anthropic stream: text + thinking phase, done excludes the reasoning text', async () => {
    currentAnthropicModel = modelWithRounds([
      round([...reasoningDelta('thinking…'), ...textDelta('Hello'), ...textDelta(' world'), finish()], 'claude-3-5-sonnet'),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    mockSettings.selectedModel = 'claude-3-5-sonnet';
    mockSettings.apiKey = 'sk-ant-key';
    mockSettings.apiType = 'anthropic';

    await handler(event, {
      sessionId: 's-ant',
      turnId: 't1',
      messages: [{ role: 'system', content: 'You are terse' }, { role: 'user', content: 'Hi' }],
    });

    expect(eventsOfType(event.sender.send, 'thinking-start')).toHaveLength(1);
    expect(eventsOfType(event.sender.send, 'thinking-end')).toHaveLength(1);
    expect(eventsOfType(event.sender.send, 'text-delta').map((c) => c.text)).toEqual(['Hello', ' world']);
    const done = eventsOfType(event.sender.send, 'done')[0];
    expect(done.content).toBe('Hello world');
    expect(done.model).toBe('claude-3-5-sonnet');

    // The stream resolves against the model swapped in via `createAnthropic`.
    expect(createAnthropicMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-ant-key', fetch: undefined }));
  });

  describe('per-message reasoning toggle (Settings > Advanced, ChatInput)', () => {
    const fakeEvent = () => ({ sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME });

    it('reasoningEnabled omitted: no providerOptions at all (unchanged pre-toggle behavior)', async () => {
      currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      await handler(fakeEvent(), { sessionId: 's1', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }] });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toBeUndefined();
    });

    it('reasoningEnabled: false, openai-compatible backend — disables via lrdChat.enable_thinking', async () => {
      currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      await handler(fakeEvent(), { sessionId: 's1', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }], reasoningEnabled: false });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toEqual({ lrdChat: { enable_thinking: false } });
    });

    it('reasoningEnabled: true, openai-compatible backend — enables via lrdChat.enable_thinking', async () => {
      currentOpenAIModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      await handler(fakeEvent(), { sessionId: 's1', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }], reasoningEnabled: true });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toEqual({ lrdChat: { enable_thinking: true } });
    });

    it('reasoningEnabled: false, anthropic — disables via native thinking, temperature untouched', async () => {
      currentAnthropicModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      mockSettings.apiType = 'anthropic';
      mockSettings.temperature = 0.4;

      await handler(fakeEvent(), {
        sessionId: 's-ant', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }],
        reasoningEnabled: false,
      });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toEqual({ anthropic: { thinking: { type: 'disabled' } } });
      expect(options.temperature).toBe(0.4);
    });

    it('reasoningEnabled: true, anthropic — enables native thinking with a budget, forces temperature to 1', async () => {
      // Anthropic's extended-thinking API rejects any temperature other than
      // 1 (and any custom top_p) once thinking is explicitly enabled.
      currentAnthropicModel = modelWithRounds([round([...reasoningDelta('hmm'), ...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      mockSettings.apiType = 'anthropic';
      mockSettings.temperature = 0.4;
      mockSettings.maxTokens = 2048;

      await handler(fakeEvent(), {
        sessionId: 's-ant', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }],
        reasoningEnabled: true,
      });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toEqual({ anthropic: { thinking: { type: 'enabled', budgetTokens: 1024 } } });
      expect(options.temperature).toBe(1);
    });

    it('reasoningEnabled: true, anthropic, no maxTokens given — budget derives from the 4096 default', async () => {
      currentAnthropicModel = modelWithRounds([round([...textDelta('Hi'), finish()])]);
      const handler = getStreamHandler();
      mockSettings.apiType = 'anthropic';

      await handler(fakeEvent(), {
        sessionId: 's-ant', turnId: 't1', messages: [{ role: 'user', content: 'Hi' }],
        reasoningEnabled: true,
      });

      const options = streamTextSpy.mock.calls[0][0];
      expect(options.providerOptions).toEqual({ anthropic: { thinking: { type: 'enabled', budgetTokens: 3072 } } });
    });
  });

});

describe('computeTurnRoundBudget + mcpToolCallLimitMessage', () => {
  it('empty limits map → 1 round (no tools)', () => {
    expect(computeTurnRoundBudget(new Map())).toBe(1);
  });

  it('any unlimited (0) server lifts the cap entirely → Infinity', () => {
    expect(computeTurnRoundBudget(new Map([['a', 0]]))).toBe(Number.POSITIVE_INFINITY);
    expect(computeTurnRoundBudget(new Map([['a', 8], ['b', 0]]))).toBe(Number.POSITIVE_INFINITY);
  });

  it('finite limits → sum + 1 (the +1 reserves the final answer round)', () => {
    expect(computeTurnRoundBudget(new Map([['a', 8]]))).toBe(9);
    expect(computeTurnRoundBudget(new Map([['a', 2], ['b', 5]]))).toBe(8);
    expect(computeTurnRoundBudget(new Map([['a', 10000]]))).toBe(10001);
  });

  it('mcpToolCallLimitMessage produces the exact user-facing string', () => {
    expect(mcpToolCallLimitMessage('Echo', 8)).toBe('MCP tool-call limit for server "Echo" reached (8 per turn)');
  });
});

describe('Agentic tool-calling loop (MCP)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    resetMockSettings();
    mockSettings.temperature = 0.7;
    mockSettings.maxTokens = 1024;
    mockSettings.selectedModel = 'gpt-4';
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
    registerAllHandlers();
    // The tests below assume unlimited calls unless they set their own limit.
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 0]]));
  });

  const getStreamHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => Promise<void>;

  const getAbortHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:abortStream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

  // Connection/generation settings come from the settings-store mock (see
  // the describe's beforeEach), not the payload.
  const basePayload = {
    sessionId: 's1',
    turnId: 'turn-1',
    messages: [{ role: 'user' as const, content: 'hi' }],
  };

  const oneServer = (serverId = 'srv-1', originalName = 'echo', serverName = 'Echo Server', qualified = 'echo_server__echo') => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [{ type: 'function', function: { name: qualified, parameters: { type: 'object' } } }],
      toolToServer: new Map([[qualified, { serverId, originalName, name: serverName }]]),
    });
  };

  it('no tools → single round, no tool events', async () => {
    currentOpenAIModel = modelWithRounds([round([...textDelta('plain'), finish()])]);
    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'done')[0]).toMatchObject({ content: 'plain' });
  });

  it('one round of tool calls → two model rounds, tool events with display serverName', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('42');
    currentOpenAIModel = modelWithRounds([
      round([toolCall('call_1', 'echo_server__echo', { a: 1 }), finish('tool-calls')]),
      round([...textDelta('final'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    const callEvent = eventsOfType(event.sender.send, 'tool-call')[0];
    expect(callEvent).toEqual({ type: 'tool-call', callId: 'call_1', toolName: 'echo', serverName: 'Echo Server' });
    const resultEvent = eventsOfType(event.sender.send, 'tool-result')[0];
    expect(resultEvent).toEqual(expect.objectContaining({ callId: 'call_1', serverName: 'Echo Server', status: 'done', result: '42' }));
    // The turn's AbortSignal is threaded into the MCP call (F2.1) — the
    // third arg is the stream's live abort signal.
    expect(mockMcpManager.callTool).toHaveBeenCalledWith('echo_server__echo', { a: 1 }, expect.any(AbortSignal));
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'final' }));
  });

  it('stamps every envelope with the round it was emitted in, including tool events from inside execute()', async () => {
    // Regression guard: `round` is bumped on `start-step` inside the stream
    // loop and read by `emit` at send time. The tool-call/tool-result events
    // are emitted from `buildAiSdkTools`'s `execute` (a different file), via
    // the SAME `emit` closure — if `round`'s source of truth and `emit`'s
    // closure ever end up in different places, these envelopes would freeze
    // at round 0 instead of tracking the actual step. The GUI's turnReducer
    // scopes preamble retraction by round, so this would be a silent bug.
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('42');
    currentOpenAIModel = modelWithRounds([
      round([toolCall('call_1', 'echo_server__echo', { a: 1 }), finish('tool-calls')]),
      round([...textDelta('final'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    const envelopes = emittedEnvelopes(event.sender.send);
    const toolCallEnvelope = envelopes.find((e) => e.event.type === 'tool-call');
    const toolResultEnvelope = envelopes.find((e) => e.event.type === 'tool-result');
    const doneEnvelope = envelopes.find((e) => e.event.type === 'done');
    expect(toolCallEnvelope?.round).toBe(0);
    expect(toolResultEnvelope?.round).toBe(0);
    expect(doneEnvelope?.round).toBe(1);
  });

  it('every round reports its own thinking phase independently', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('42');
    currentOpenAIModel = modelWithRounds([
      round([...reasoningDelta('deciding'), toolCall('call_1', 'echo_server__echo', {}), finish('tool-calls')]),
      round([...reasoningDelta('answering'), ...textDelta('final answer'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(eventsOfType(event.sender.send, 'thinking-start')).toHaveLength(2);
    // Only the round that goes on to produce text closes its thinking phase.
    expect(eventsOfType(event.sender.send, 'thinking-end')).toHaveLength(1);
    expect(eventsOfType(event.sender.send, 'text-delta').some((c) => c.text === 'final answer')).toBe(true);
  });

  it('tool error → error event sent, loop continues to a recovered final answer', async () => {
    oneServer();
    mockMcpManager.callTool.mockRejectedValue(new Error('boom'));
    currentOpenAIModel = modelWithRounds([
      round([toolCall('call_1', 'echo_server__echo', {}), finish('tool-calls')]),
      round([...textDelta('recovered'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    const resultEvent = eventsOfType(event.sender.send, 'tool-result')[0];
    expect(resultEvent).toEqual(expect.objectContaining({ status: 'error', error: 'boom', serverName: 'Echo Server' }));
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'recovered' }));
  });

  it('prepareStep stops offering an exhausted server\'s tools — the model finishes instead of being allowed to retry', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('x');
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 2]]));

    // Only 2 tool-calling rounds are scripted, followed by a natural
    // text-only finish — with the limit reached after round 2, the real
    // fix means the model is never offered the tool again for round 3, so
    // there is nothing left for it to retry.
    currentOpenAIModel = modelWithRounds([
      round([toolCall('call_1', 'echo_server__echo', {}), finish('tool-calls')]),
      round([toolCall('call_2', 'echo_server__echo', {}), finish('tool-calls')]),
      round([...textDelta('done after limit'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(2);
    const results = eventsOfType(event.sender.send, 'tool-result');
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.status === 'done')).toBe(true);
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'done after limit' }));

    // The real proof this is `prepareStep` filtering, not just "the mock
    // wasn't scripted to retry": rounds 1-2 are still offered the tool,
    // round 3's actual request to the model carries no tools at all.
    expect(currentOpenAIModel.doStreamCalls[0]?.tools).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'echo_server__echo' })]),
    );
    expect(currentOpenAIModel.doStreamCalls[1]?.tools).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'echo_server__echo' })]),
    );
    expect(currentOpenAIModel.doStreamCalls[2]?.tools ?? []).toEqual([]);
  });

  // This test (and "custom raised limit (3)" below) scripts a misbehaving
  // model that keeps requesting the tool one round past its limit anyway.
  // Verified against the real `ai` SDK (not just asserted): once
  // `prepareStep` excludes a tool from `activeTools` for a step, a model
  // that calls it anyway never reaches our `execute()` at all — the SDK's
  // own tool-call validation treats it as an unknown tool for that step,
  // synthesizes an internal tool-error fed back to the model, and neither
  // our `[Tool error]` message nor any `tool-call`/`tool-result`
  // `StreamEvent` is produced for that attempt (unlike the true
  // `execute()`-time safety net, which only fires for calls made in
  // parallel within a single step — see "per-server limits are
  // independent" below). The turn simply completes once `stopWhen`'s
  // step-count backstop is reached, with no extra chip of any kind.
  it('default tool-call limit (8): 8 executed; a 9th attempt produces no extra chip and the turn still completes', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('x');
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 8]]));

    const rounds = Array.from({ length: 9 }, (_, i) =>
      round([toolCall(`call_${i}`, 'echo_server__echo', {}), finish('tool-calls')]),
    );
    currentOpenAIModel = modelWithRounds(rounds);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(8);
    expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(8);
    const results = eventsOfType(event.sender.send, 'tool-result');
    expect(results).toHaveLength(8);
    expect(results.every((r) => r.status === 'done')).toBe(true);
    expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'done')).toHaveLength(1);
  });

  it('0 = unlimited → no fixed round cap (5 tool-calling rounds then a final answer)', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('x');
    // Describe default (srv-1 → 0) = unlimited.

    const toolRounds = Array.from({ length: 5 }, (_, i) =>
      round([toolCall(`call_${i}`, 'echo_server__echo', {}), finish('tool-calls')]),
    );
    currentOpenAIModel = modelWithRounds([...toolRounds, round([...textDelta('unlimited final'), finish()])]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(5);
    const results = eventsOfType(event.sender.send, 'tool-result');
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.status === 'done')).toBe(true);
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'unlimited final' }));
  });

  // See the comment above "default tool-call limit (8)" — same verified
  // behavior at a different limit.
  it('custom raised limit (3): 3 executed; a 4th attempt produces no extra chip and the turn still completes', async () => {
    oneServer();
    mockMcpManager.callTool.mockResolvedValue('x');
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 3]]));

    const rounds = Array.from({ length: 4 }, (_, i) =>
      round([toolCall(`call_${i}`, 'echo_server__echo', {}), finish('tool-calls')]),
    );
    currentOpenAIModel = modelWithRounds(rounds);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(3);
    expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(3);
    const results = eventsOfType(event.sender.send, 'tool-result');
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.status === 'done')).toBe(true);
    expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'done')).toHaveLength(1);
  });

  // All 4 calls happen within a single round, before any `prepareStep` gets
  // a chance to react — this is exactly the same-step overshoot case the
  // `execute()`-time safety net exists for, and this test's unchanged pass
  // is the confirmation that net survived the `prepareStep` refactor.
  it('per-server limits are independent — parallel calls in one round count per server', async () => {
    mockMcpManager.getLlmToolsBundle.mockReturnValue({
      tools: [
        { type: 'function', function: { name: 'alpha__echo', parameters: { type: 'object' } } },
        { type: 'function', function: { name: 'beta__echo', parameters: { type: 'object' } } },
      ],
      toolToServer: new Map([
        ['alpha__echo', { serverId: 'srv-a', originalName: 'echo', name: 'Alpha' }],
        ['beta__echo', { serverId: 'srv-b', originalName: 'echo', name: 'Beta' }],
      ]),
    });
    mockMcpManager.callTool.mockResolvedValue('x');
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-a', 2], ['srv-b', 1]]));

    currentOpenAIModel = modelWithRounds([
      round([
        toolCall('call_a1', 'alpha__echo', {}),
        toolCall('call_b1', 'beta__echo', {}),
        toolCall('call_a2', 'alpha__echo', {}),
        toolCall('call_a3', 'alpha__echo', {}),
        finish('tool-calls'),
      ]),
      round([...textDelta('parallel final'), finish()]),
    ]);

    const handler = getStreamHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    await handler(event, basePayload);

    expect(mockMcpManager.callTool).toHaveBeenCalledTimes(3); // A×2 + B×1
    const results = eventsOfType(event.sender.send, 'tool-result');
    expect(results).toHaveLength(4);
    expect(results.filter((r) => r.status === 'done')).toHaveLength(3);
    // Blocked by the budget, not a genuine failure — 'limited', not 'error'.
    const blocked = results.filter((r) => r.status === 'limited');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toEqual(expect.objectContaining({ callId: 'call_a3', serverName: 'Alpha', error: mcpToolCallLimitMessage('Alpha', 2) }));
    expect(results.filter((r) => r.status === 'error')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'done')[0]).toEqual(expect.objectContaining({ content: 'parallel final' }));
  });

  it('abort DURING an MCP tool call ends the turn — no result, no next round, no done', async () => {
    oneServer();
    let releaseTool: (value: string) => void = () => {};
    mockMcpManager.callTool.mockImplementation(() => new Promise<string>((resolve) => { releaseTool = resolve; }));

    currentOpenAIModel = modelWithRounds([round([toolCall('call_1', 'echo_server__echo', {}), finish('tool-calls')])]);

    const handler = getStreamHandler();
    const abortHandler = getAbortHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    const pending = handler(event, basePayload);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(1);
    expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);

    abortHandler(trustedEvent(), { sessionId: 's1' });
    releaseTool('42');
    await pending;

    expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'done')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
  });

  it('abort mid-round → no further rounds, no done/error events', async () => {
    let openController: ReadableStreamDefaultController<V4Part> | undefined;
    currentOpenAIModel = new MockLanguageModelV4({
      doStream: (() => Promise.resolve({
        stream: new ReadableStream<V4Part>({
          start(controller) {
            openController = controller;
            controller.enqueue({ type: 'stream-start', warnings: [] });
          },
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      })) as any,
    });

    const handler = getStreamHandler();
    const abortHandler = getAbortHandler();
    const event = { sender: { mainFrame: TRUSTED_FRAME, send: vi.fn(), isDestroyed: () => false }, senderFrame: TRUSTED_FRAME };
    const pending = handler(event, basePayload);
    await new Promise((resolve) => setTimeout(resolve, 20));

    abortHandler(trustedEvent(), { sessionId: 's1' });
    openController?.close();
    await pending;

    expect(eventsOfType(event.sender.send, 'done')).toHaveLength(0);
    expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
  });
});

describe('centroid-rebuild broadcast (registerAllHandlers → registerCategoryHandlers)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerAllHandlers();
  });

  it('broadcasts the centroid rebuild scheduler status to every open window', () => {
    expect(mockOnStatusChange).toHaveBeenCalledTimes(1);
    const statusListener = mockOnStatusChange.mock.calls[0][0];

    const sendA = vi.fn();
    const sendB = vi.fn();
    mockGetAllWindows.mockReturnValue([{ webContents: { send: sendA } }, { webContents: { send: sendB } }]);

    statusListener(2);

    expect(sendA).toHaveBeenCalledWith('categor:centroid-rebuild-status', { pendingCount: 2 });
    expect(sendB).toHaveBeenCalledWith('categor:centroid-rebuild-status', { pendingCount: 2 });
  });
});

describe('Local Embeddings IPC Handlers (registerAllHandlers → registerEmbeddingsHandlers)', () => {
  const MODEL_ID = 'Xenova/multilingual-e5-small';

  function seedDownloaded(modelId: string): void {
    const onnxDir = path.join(tmpDir, 'models', modelId, 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    fs.writeFileSync(path.join(onnxDir, 'model_quantized.onnx'), 'fake-onnx-bytes');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    fakeWorkers = [];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrd-local-embeddings-ipc-test-'));
    registerAllHandlers();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const getHandler = (channel: string) => mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === channel)?.[1];

  it('embed:listModels annotates the curated list with real download state', async () => {
    seedDownloaded(MODEL_ID);
    const handler = getHandler('embed:listModels');
    const result = (await handler(trustedEvent())) as Array<{ id: string; downloaded: boolean }>;

    const entry = result.find((m) => m.id === MODEL_ID);
    expect(entry?.downloaded).toBe(true);
    expect(result.some((m) => m.id !== MODEL_ID && m.downloaded === false)).toBe(true);
  });

  it('embed:deleteModel removes the model from disk', () => {
    seedDownloaded(MODEL_ID);
    const handler = getHandler('embed:deleteModel');

    handler(trustedEvent(), MODEL_ID);

    expect(isModelDownloaded(MODEL_ID)).toBe(false);
  });

  it('embed:downloadModel forwards worker progress to the renderer channel and sends ready at the end', async () => {
    const handler = getHandler('embed:downloadModel');
    const sent: unknown[] = [];
    const fakeEvent = { sender: { mainFrame: TRUSTED_FRAME, isDestroyed: () => false, send: (_channel: string, payload: unknown) => sent.push(payload) }, senderFrame: TRUSTED_FRAME };

    const handlerPromise = handler(fakeEvent, MODEL_ID);
    const w = fakeWorkers[0];
    const downloadCall = w.postMessage.mock.calls.find((c: unknown[]) => (c[0] as { type: string }).type === 'download');
    const downloadMsg = downloadCall?.[0] as { id: number };
    w.emit('message', { id: downloadMsg.id, type: 'progress', info: { status: 'progress', file: 'model.onnx', loaded: 10, total: 100 } });
    w.emit('message', { id: downloadMsg.id, type: 'done' });
    await handlerPromise;

    expect(sent).toEqual([
      { modelId: MODEL_ID, status: 'progress', file: 'model.onnx', loaded: 10, total: 100 },
      { modelId: MODEL_ID, status: 'ready' },
    ]);
  });
});

describe('IPC security (F3.4 sender check + stream arg validation)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    resetMockSettings();
    currentOpenAIModel = new MockLanguageModelV4({});
    currentAnthropicModel = new MockLanguageModelV4({});
    registerAllHandlers();
  });

  /** An event whose senderFrame differs from sender.mainFrame — fails `isTrustedSenderFrame`. */
  const untrustedEvent = () => ({
    sender: { mainFrame: {}, send: vi.fn(), isDestroyed: () => false },
    senderFrame: {},
  });

  it('loop channel (mcp:list) rejects an untrusted sender frame', () => {
    const handler = mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === 'mcp:list')?.[1] as
      | ((...args: unknown[]) => unknown)
      | undefined;
    if (!handler) throw new Error('mcp:list handler not registered');
    expect(() => handler(untrustedEvent())).toThrow('untrusted sender frame');
  });

  it('ai:stream ignores an untrusted sender frame (early return, no events emitted)', async () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:stream')?.[1] as
      (event: unknown, payload: unknown) => Promise<void>;
    const event = untrustedEvent();
    await handler(event, { sessionId: 's1', turnId: 't1', messages: [{ role: 'user', content: 'hi' }] });
    expect(event.sender.send).not.toHaveBeenCalled();
  });

  it('ai:abortStream ignores an untrusted sender frame (early return, no abort)', () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:abortStream')?.[1] as
      (event: unknown, payload: unknown) => void;
    const event = untrustedEvent();
    handler(event, { sessionId: 's1' });
    expect(event.sender.send).not.toHaveBeenCalled();
  });

  it('embed:downloadModel rejects an untrusted sender frame', async () => {
    const handler = mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === 'embed:downloadModel')?.[1] as
      | ((...args: unknown[]) => Promise<void>)
      | undefined;
    if (!handler) throw new Error('embed:downloadModel handler not registered');
    await expect(handler(untrustedEvent(), 'model-id')).rejects.toThrow('untrusted sender frame');
  });

  it('ai:stream emits an error event for malformed params (missing sessionId)', async () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:stream')?.[1] as
      (event: unknown, payload: unknown) => Promise<void>;
    const event = trustedEvent();
    await handler(event, { turnId: 't1', messages: [{ role: 'user', content: 'hi' }] });
    const errors = eventsOfType(event.sender.send, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].kind).toBe('other');
    expect(errors[0].raw).toContain('sessionId');
  });

  it('ai:stream emits an error event for malformed params (bad message role)', async () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:stream')?.[1] as
      (event: unknown, payload: unknown) => Promise<void>;
    const event = trustedEvent();
    await handler(event, { sessionId: 's1', turnId: 't1', messages: [{ role: 'invalid', content: 'hi' }] });
    const errors = eventsOfType(event.sender.send, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].kind).toBe('other');
    expect(errors[0].raw).toContain('role');
  });

  it('ai:stream emits an error event for malformed params (non-object payload)', async () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:stream')?.[1] as
      (event: unknown, payload: unknown) => Promise<void>;
    const event = trustedEvent();
    await handler(event, 'not an object');
    const errors = eventsOfType(event.sender.send, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].kind).toBe('other');
    expect(errors[0].raw).toContain('object');
  });

  it('ai:stream emits an error event for malformed params (missing messages array)', async () => {
    const handler = mockIpcMain.on.mock.calls.find((c: unknown[]) => c[0] === 'ai:stream')?.[1] as
      (event: unknown, payload: unknown) => Promise<void>;
    const event = trustedEvent();
    await handler(event, { sessionId: 's1', turnId: 't1' });
    const errors = eventsOfType(event.sender.send, 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].kind).toBe('other');
    expect(errors[0].raw).toContain('messages');
  });
});

describe('log:write (renderer error routing)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerAllHandlers();
  });

  it('is registered through the registry loop and forwards the payload to the logging handler (inheriting the sender-frame check)', async () => {
    const handler = mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === 'log:write')?.[1] as
      (event: unknown, payload: unknown) => unknown;
    expect(handler).toBeDefined();
    await handler(trustedEvent(), { source: 'window.onerror', message: 'boom' });
    expect(mockWriteLog).toHaveBeenCalledWith({ source: 'window.onerror', message: 'boom' });
  });

  it('rejects an untrusted sender frame — the inherited F3.4 check, not a separate one', () => {
    const handler = mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === 'log:write')?.[1] as
      (event: unknown, payload: unknown) => unknown;
    const untrusted = { sender: { mainFrame: {}, send: vi.fn(), isDestroyed: () => false }, senderFrame: { different: true } };
    expect(() => handler(untrusted, { source: 'window.onerror', message: 'boom' })).toThrow(/untrusted sender frame/);
    expect(mockWriteLog).not.toHaveBeenCalled();
  });
});

describe('wrapIpc (failure contract of the registration loop)', () => {
  const register = (event: { channel: string; handler: (...a: never[]) => unknown; errorContext?: string }) => {
    registerEvents([event]);
    return mockIpcMain.handle.mock.calls.find((c: unknown[]) => c[0] === event.channel)?.[1] as
      (e: unknown, ...a: unknown[]) => Promise<unknown>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prefixes the module-owned context with the bare message (no "Error: Error:") and keeps the cause', async () => {
    const original = new Error('db down');
    const handler = register({ channel: 'x:fail', errorContext: 'do the thing', handler: () => { throw original; } });
    const rejection = (await handler(trustedEvent()).catch((e: unknown) => e)) as Error & { cause?: unknown };
    expect(rejection.message).toBe('Failed to do the thing: db down');
    expect(rejection.cause).toBe(original);
  });

  it('logs the original error (with its stack) in main before rethrowing', async () => {
    const original = new Error('db down');
    const handler = register({ channel: 'x:log', errorContext: 'do the thing', handler: () => { throw original; } });
    await handler(trustedEvent()).catch(() => {});
    expect(mockLogWarn).toHaveBeenCalledWith('x:log failed:', original);
  });

  it('wraps async rejections and non-Error throws', async () => {
    const asyncHandler = register({ channel: 'x:async', errorContext: 'ctx', handler: async () => { throw new Error('late'); } });
    await expect(asyncHandler(trustedEvent())).rejects.toThrow('Failed to ctx: late');
    const stringHandler = register({ channel: 'x:str', errorContext: 'ctx', handler: () => { throw 'plain'; } });
    await expect(stringHandler(trustedEvent())).rejects.toThrow('Failed to ctx: plain');
  });

  it('passes the error through untouched when the entry declares no errorContext', async () => {
    const original = new Error('already user-facing');
    const handler = register({ channel: 'x:raw', handler: () => { throw original; } });
    await expect(handler(trustedEvent())).rejects.toBe(original);
  });

  it('returns the handler result and forwards the args on success', async () => {
    const fn = vi.fn((a: string, b: number) => `${a}${b}`);
    const handler = register({ channel: 'x:ok', errorContext: 'ctx', handler: fn as (...a: never[]) => unknown });
    await expect(handler(trustedEvent(), 'n', 2)).resolves.toBe('n2');
    expect(fn).toHaveBeenCalledWith('n', 2);
  });
});

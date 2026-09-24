import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_MODEL, mcpToolCallLimitMessage } from '@lrdchat/constants';
import type { AgenticMessage, ApiType, LlmTool } from '../types.js';
import type { StreamEnvelope, StreamEvent } from '@lrdchat/stream';
import { STREAM_EVENT_CHANNEL } from '@lrdchat/stream';

const mockIpcMain = {
  on: vi.fn(),
  handle: vi.fn(),
};

const mockMcpManager = {
  getLlmToolsBundle: vi.fn(),
  callTool: vi.fn(),
  getToolCallLimits: vi.fn(),
};

vi.mock('electron', () => ({
  ipcMain: mockIpcMain,
}));

vi.mock('../mcp/manager.js', () => ({
  mcpManager: mockMcpManager,
}));

vi.stubGlobal('fetch', vi.fn());

const {
  registerAIHandlers,
  streamOnce,
  buildOpenAIRequestBody,
  computeTurnRoundBudget,
  consumeThinkTags,
  createThinkFilterState,
  flushPendingContent,
} = await import('./ai.js');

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

/** `streamOnce` takes an options object now; this keeps the call sites terse. */
const runStreamOnce = (
  sessionId: string,
  messages: AgenticMessage[],
  tools: LlmTool[] | undefined,
  apiEndpoint: string,
  type: ApiType,
  apiKey: string | undefined,
  model: string | undefined,
  temperature: number | undefined,
  maxTokens: number | undefined,
  emit: (event: StreamEvent) => void,
  fetchAbortController: AbortController,
) =>
  streamOnce({ sessionId, messages, tools, apiEndpoint, type, apiKey, model, temperature, maxTokens, emit, fetchAbortController });

/** Default: no MCP servers connected — byte-identical pre-MCP behavior. */
const resetMcpMocks = () => {
  mockMcpManager.getLlmToolsBundle.mockReturnValue({ tools: [], toolToServer: new Map() });
  mockMcpManager.callTool.mockResolvedValue('tool result');
  // The ai:stream handler reads the limits on EVERY invocation — the empty
  // map (budget 1) is the safe default for the no-tools tests that run only
  // resetMcpMocks (the top-level and Anthropic describes, outside the
  // agentic describe).
  mockMcpManager.getToolCallLimits.mockReturnValue(new Map());
};

describe('consumeThinkTags — inline <think> filtering (pure)', () => {
  const run = (chunks: string[]): { content: string; thinkStarts: number; pendingAtEnd: string } => {
    const state = createThinkFilterState();
    let content = '';
    let thinkStarts = 0;
    for (const chunk of chunks) {
      consumeThinkTags(
        state,
        chunk,
        (t) => { content += t; },
        () => { thinkStarts += 1; },
      );
    }
    return { content, thinkStarts, pendingAtEnd: state.pendingBuffer };
  };

  it('passes plain content through untouched — no tag, no-op', () => {
    const { content, thinkStarts } = run(['just a normal answer, nothing special.']);
    expect(content).toBe('just a normal answer, nothing special.');
    expect(thinkStarts).toBe(0);
  });

  it('strips a <think>...</think> block that arrives in one chunk', () => {
    const { content, thinkStarts } = run(['before <think>reasoning here</think> after']);
    expect(content).toBe('before  after');
    expect(thinkStarts).toBe(1);
  });

  it('strips a think block whose open/close tags are split across chunks', () => {
    const { content, thinkStarts } = run([
      'before <th',
      'ink>reasoning ',
      'continues</th',
      'ink> after',
    ]);
    expect(content).toBe('before  after');
    expect(thinkStarts).toBe(1);
  });

  it('</think> and trailing real content arriving in the SAME chunk both take effect', () => {
    const { content, thinkStarts } = run(['<think>hmm</think>the actual answer']);
    expect(content).toBe('the actual answer');
    expect(thinkStarts).toBe(1);
  });

  it('a literal "<thi" that never becomes a real tag is flushed at stream end via flushPendingContent', () => {
    const state = createThinkFilterState();
    let content = '';
    consumeThinkTags(state, 'the code is <thi', (t) => { content += t; }, () => {});
    // Held back — could still become "<think>" with more chunks.
    expect(content).toBe('the code is ');
    expect(state.pendingBuffer).toBe('<thi');

    flushPendingContent(state, (t) => { content += t; });
    expect(content).toBe('the code is <thi');
    expect(state.pendingBuffer).toBe('');
  });

  it('flushPendingContent is a no-op while still inside an unterminated think block', () => {
    const state = createThinkFilterState();
    consumeThinkTags(state, '<think>never closed', () => {}, () => {});
    expect(state.inThinkTag).toBe(true);

    let flushed = false;
    flushPendingContent(state, () => { flushed = true; });
    expect(flushed).toBe(false);
  });
});

describe('AI IPC Handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    registerAIHandlers();
  });

  it('getModels handler returns models', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          data: [
            { id: 'm1', name: 'gpt-4', owned_by: 'openai' },
            { id: 'm2', name: 'claude-3', owned_by: 'anthropic' },
          ],
        }),
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find(

      (call: unknown[]) => call[0] === 'ai:getModels'
    )?.[1];

    expect(handler).toBeDefined();

    const result = await handler(null, 'http://localhost:8000/v1');

    expect(result).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'm1', name: 'gpt-4', ownedBy: 'openai' }),
        expect.objectContaining({ id: 'm2', name: 'claude-3', ownedBy: 'anthropic' }),
      ])
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/models',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('sendMessage handler streams response', async () => {
    const streamChunks = [
      { choices: [{ delta: { content: 'Hello' } }] },
      { choices: [{ delta: { content: ' world' } }] },
    ];

    const encoder = new TextEncoder();
    const chunkStrings = streamChunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
    const finalChunk = 'data: [DONE]\n\n';

    const readableStream = new ReadableStream({
      start(controller) {
        for (const chunk of chunkStrings) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.enqueue(encoder.encode(finalChunk));
        controller.close();
      },
    });

    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        body: readableStream,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(

      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];

    expect(handler).toBeDefined();

    const event = {
      sender: { send: vi.fn(), isDestroyed: () => false },
    };

    handler(event, {
      sessionId: 's1',
      messages: [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: 'Hello' },
      ],
      apiEndpoint: 'http://localhost:8000/v1',
      temperature: 0.7,
      maxTokens: 1024,
      model: 'gpt-4',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const chunkCalls = eventsOfType(event.sender.send, 'text-delta');

    expect(chunkCalls.length).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('Hello'),
      })
    );
  });

  it('ai:stream respects a non-default apiEndpoint (F-06)', async () => {
    const encoder = new TextEncoder();
    const chunkString = `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n`;
    const readableStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(chunkString));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body: readableStream }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];
    expect(handler).toBeDefined();

    const event = {
      sender: { send: vi.fn(), isDestroyed: () => false },
    };

    handler(event, {
      sessionId: 's-custom',
      messages: [{ role: 'user', content: 'Hi' }],
      apiEndpoint: 'http://my-lm-studio:8080/v1',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    // Regression: the passed endpoint (not the default) must be used.
    expect(fetchMock).toHaveBeenCalledWith(
      'http://my-lm-studio:8080/v1/chat/completions',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('ai:stream forwards multimodal content parts verbatim in the request body', async () => {
    const encoder = new TextEncoder();
    const chunkString = `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n`;
    const readableStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(chunkString));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });

    const fetchMock = vi.fn(
      (_url: string, _init?: { method?: string; body?: string }) =>
        Promise.resolve({ ok: true, body: readableStream }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];
    expect(handler).toBeDefined();

    const event = {
      sender: { send: vi.fn(), isDestroyed: () => false },
    };

    const imagePart = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
    handler(event, {
      sessionId: 's-img',
      messages: [
        { role: 'system', content: 'You are helpful' },
        { role: 'user', content: [{ type: 'text', text: 'describe' }, imagePart] },
      ],
      apiEndpoint: 'http://localhost:8000/v1',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== 'string') throw new Error('expected a JSON string body');
    const parsed = JSON.parse(body);
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[0]).toEqual({ role: 'system', content: 'You are helpful' });
    expect(parsed.messages[1]).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'describe' }, imagePart],
    });
  });

  it('separates reasoning_content from content', async () => {
    const streamChunks = [
      { choices: [{ delta: { reasoning_content: 'Let me think...' } }] },
      { choices: [{ delta: { reasoning_content: 'about this.' } }] },
      { choices: [{ delta: { content: 'Hello' } }] },
      { choices: [{ delta: { content: ' world' } }] },
    ];

    const encoder = new TextEncoder();
    const chunkStrings = streamChunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
    const finalChunk = 'data: [DONE]\n\n';

    const readableStream = new ReadableStream({
      start(controller) {
        for (const chunk of chunkStrings) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.enqueue(encoder.encode(finalChunk));
        controller.close();
      },
    });

    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        body: readableStream,
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(

      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];

    const event = {
      sender: { send: vi.fn(), isDestroyed: () => false },
    };

    handler(event, {
      sessionId: 's1',
      messages: [{ role: 'user', content: 'Test' }],
      apiEndpoint: 'http://localhost:8000/v1',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    // Should have thinking event
    const thinkingCalls = eventsOfType(event.sender.send, 'thinking-start');
    expect(thinkingCalls.length).toBe(1);

    // Should have thinking-done event when content starts
    const thinkingDoneCalls = eventsOfType(event.sender.send, 'thinking-end');
    expect(thinkingDoneCalls.length).toBe(1);

    // Should have content chunks (not reasoning)
    const chunkCalls = eventsOfType(event.sender.send, 'text-delta');
    expect(chunkCalls.length).toBe(2);
    expect(chunkCalls[0].text).toBe('Hello');
    expect(chunkCalls[1].text).toBe(' world');

    // Should have stream-done with only content (no reasoning)
    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].content).toBe('Hello world');
  });

  it('getModels handler includes Authorization header when apiKey provided', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: 'm1', name: 'gpt-4', owned_by: 'openai' }] }),
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:getModels'
    )?.[1];
    expect(handler).toBeDefined();

    await handler(null, 'http://localhost:8000/v1', 'secret-key');

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/models',
      expect.objectContaining({ headers: { Authorization: 'Bearer secret-key' } }),
    );
  });

  it('ai:stream sends Authorization header when apiKey provided', async () => {
    const readableStream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body: readableStream }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];
    expect(handler).toBeDefined();

    const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
    handler(event, {
      sessionId: 's-auth',
      messages: [{ role: 'user', content: 'Hi' }],
      apiEndpoint: 'http://localhost:8000/v1',
      apiKey: 'secret-key',
    });

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/chat/completions',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer secret-key' }) }),
    );
  });

  it('ai:generateTitle uses the passed endpoint and sends auth header', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content: 'My Title' } }] }),
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:generateTitle'
    )?.[1];
    expect(handler).toBeDefined();

    const title = await handler(null, {
      userMessage: 'Hello there',
      apiEndpoint: 'http://custom-endpoint:9000/v1',
      model: 'gpt-4',
      apiKey: 'secret-key',
    });

    expect(title).toBe('My Title');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://custom-endpoint:9000/v1/chat/completions',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer secret-key' }) }),
    );
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    const body = JSON.parse(init.body);
    // Same request config as a normal chat turn (buildOpenAIRequestBody),
    // just with reasoning turned off — no maxTokens passed here, so it's
    // buildOpenAIRequestBody's own 4096 default, same as a chat turn would get.
    expect(body.enable_thinking).toBe(false);
    expect(body.max_tokens).toBe(4096);
  });

  const getTestConnectionHandler = () =>
    mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:testConnection')?.[1];

  it('testConnection returns ok + compatible + models for a valid /models body', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve({ data: [{ id: 'm1', name: 'gpt-4', owned_by: 'openai' }] }) });
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    expect(handler).toBeDefined();

    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1' });

    expect(result.ok).toBe(true);
    expect(result.compatible).toBe(true);
    expect(result.models).toEqual([expect.objectContaining({ id: 'm1', name: 'gpt-4', ownedBy: 'openai' })]);
  });

  it('testConnection returns unreachable on fetch rejection', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('ECONNREFUSED')));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1' });

    expect(result).toEqual({ ok: false, compatible: false, errorKind: 'unreachable' });
  });

  it('testConnection returns auth-required on HTTP 401', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized' }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1' });

    expect(result.errorKind).toBe('auth-required');
  });

  it('testConnection returns not-compatible on HTTP 404', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 404, statusText: 'Not Found' }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1' });

    expect(result.errorKind).toBe('not-compatible');
  });

  it('testConnection returns not-compatible when body lacks data[].id', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ value: 'nope' }) }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1' });

    expect(result.errorKind).toBe('not-compatible');
  });

  it('testConnection returns invalid-url without calling fetch', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getTestConnectionHandler();
    const result = await handler(null, { apiEndpoint: 'not a url' });

    expect(result.errorKind).toBe('invalid-url');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ai:stream tolerates a destroyed sender (closed window mid-stream)', async () => {
    const encoder = new TextEncoder();
    const chunkString = `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' } }] })}\n\n`;
    const readableStream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(chunkString));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body: readableStream }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.on.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai:stream'
    )?.[1];
    expect(handler).toBeDefined();

    const event = {
      sender: { send: vi.fn(), isDestroyed: () => true },
    };

    const result = handler(event, {
      sessionId: 's-destroyed',
      messages: [{ role: 'user', content: 'Hello' }],
      apiEndpoint: 'http://localhost:8000/v1',
      model: 'gpt-4',
    });

    await expect(result).resolves.toBeUndefined();
    expect(event.sender.send).not.toHaveBeenCalled();
  });

  const runStream = (payload: Record<string, unknown>, chunkObjects: unknown[]) => {
    const encoder = new TextEncoder();
    const readableStream = new ReadableStream({
      start(controller) {
        for (const obj of chunkObjects) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, body: readableStream })));

    const handler = mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1];
    expect(handler).toBeDefined();
    const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
    handler(event, payload);
    return event;
  };

  it('ai:stream-done reports the model echoed by the backend when present', async () => {
    const event = runStream(
      {
        sessionId: 's-model-echo',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
        model: 'requested-model',
      },
      [{ model: 'served-model', choices: [{ delta: { content: 'Hi' } }] }],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].model).toBe('served-model');
  });

  it('ai:stream-done falls back to the requested model when the backend omits it', async () => {
    const event = runStream(
      {
        sessionId: 's-model-req',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
        model: 'requested-model',
      },
      [{ choices: [{ delta: { content: 'Hi' } }] }],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].model).toBe('requested-model');
  });

  it('ai:stream-done falls back to DEFAULT_MODEL when neither is present', async () => {
    const event = runStream(
      {
        sessionId: 's-model-default',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
      },
      [{ choices: [{ delta: { content: 'Hi' } }] }],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].model).toBe(DEFAULT_MODEL);
  });
});

describe('AI IPC Handlers — Anthropic apiType', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMcpMocks();
    registerAIHandlers();
  });

  const getStreamHandler = () => {
    const handler = mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1];
    expect(handler).toBeDefined();
    return handler;
  };

  /** Feed an Anthropic SSE stream (no `[DONE]` — ends on message_stop). */
  const runAnthropicStream = (payload: Record<string, unknown>, events: unknown[], withStop = true) => {
    const encoder = new TextEncoder();
    const readableStream = new ReadableStream({
      start(controller) {
        for (const obj of events) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        }
        if (withStop) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'message_stop' })}\n\n`));
        }
        controller.close();
      },
    });
    const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body: readableStream }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = getStreamHandler();
    const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
    handler(event, payload);
    return { event, fetchMock };
  };

  const chunkCallsOf = (event: { sender: { send: SendSpy } }) => eventsOfType(event.sender.send, 'text-delta');

  it('Anthropic stream happy path: /messages, x-api-key auth, top-level system + max_tokens', async () => {
    const events = [
      { type: 'message_start', message: { id: 'msg_1', model: 'claude-3-5-sonnet' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' world' } },
    ];
    const { event, fetchMock } = runAnthropicStream(
      {
        sessionId: 's-ant',
        messages: [
          { role: 'system', content: 'You are terse' },
          { role: 'user', content: 'Hi' },
        ],
        apiEndpoint: 'http://localhost:8000/v1',
        model: 'claude-3-5-sonnet',
        apiKey: 'sk-ant-key',
        temperature: 0.5,
        maxTokens: 1024,
        apiType: 'anthropic',
      },
      events,
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    // Chunks in order
    const chunkCalls = chunkCallsOf(event);
    expect(chunkCalls.map((c) => c.text)).toEqual(['Hello', ' world']);

    // Single stream-done with the joined text
    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].content).toBe('Hello world');

    // fetch went to {base}/messages with Anthropic auth (x-api-key, NOT Bearer)
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; headers: Record<string, string>; body: string }];
    expect(url).toBe('http://localhost:8000/v1/messages');
    expect(init.headers['x-api-key']).toBe('sk-ant-key');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
    expect(init.headers).not.toHaveProperty('Authorization');

    // Body: top-level system + required max_tokens + stream, no system role in messages
    const body = JSON.parse(init.body);
    expect(body.system).toBe('You are terse');
    expect(body.max_tokens).toBe(1024);
    expect(body.temperature).toBe(0.5);
    expect(body.stream).toBe(true);
    expect(body.messages).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  it('Anthropic stream omits x-api-key for local backends without an API key', async () => {
    const { fetchMock } = runAnthropicStream(
      {
        sessionId: 's-ant-nokey',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
        apiType: 'anthropic',
      },
      [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(init.headers).not.toHaveProperty('x-api-key');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('Anthropic thinking phase: thinking_delta signals, text_delta streams, done excludes thinking', async () => {
    const { event } = runAnthropicStream(
      {
        sessionId: 's-ant-think',
        messages: [{ role: 'user', content: 'Think' }],
        apiEndpoint: 'http://localhost:8000/v1',
        apiType: 'anthropic',
      },
      [
        { type: 'message_start', message: { id: 'msg_1', model: 'claude-3-5-sonnet' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me think…' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: ' about it.' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Answer' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: ' text' } },
      ],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const thinkingCalls = eventsOfType(event.sender.send, 'thinking-start');
    expect(thinkingCalls.length).toBe(1);
    const thinkingDoneCalls = eventsOfType(event.sender.send, 'thinking-end');
    expect(thinkingDoneCalls.length).toBe(1);

    // Only text reaches the chunk channel (thinking never appended)
    expect(chunkCallsOf(event).map((c) => c.text)).toEqual(['Answer', ' text']);

    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].content).toBe('Answer text');
  });

  it('Anthropic stream reflects message_start.message.model in stream-done', async () => {
    const { event } = runAnthropicStream(
      {
        sessionId: 's-ant-model',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
        model: 'requested-model',
        apiType: 'anthropic',
      },
      [
        { type: 'message_start', message: { id: 'msg_1', model: 'served-model' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } },
      ],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].model).toBe('served-model');
  });

  it('Anthropic stream converts multimodal parts to image blocks in the request body', async () => {
    const imagePart = { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } };
    const { fetchMock } = runAnthropicStream(
      {
        sessionId: 's-ant-img',
        messages: [
          { role: 'system', content: 'You are terse' },
          { role: 'user', content: [{ type: 'text', text: 'describe' }, imagePart] },
        ],
        apiEndpoint: 'http://localhost:8000/v1',
        apiType: 'anthropic',
      },
      [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } }],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    const body = JSON.parse(init.body);
    expect(body.system).toBe('You are terse');
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'describe' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
        ],
      },
    ]);
  });

  it('Anthropic stream ignores unknown SSE event types (content_block_start/stop, message_delta)', async () => {
    const { event } = runAnthropicStream(
      {
        sessionId: 's-ant-unknown',
        messages: [{ role: 'user', content: 'Hi' }],
        apiEndpoint: 'http://localhost:8000/v1',
        apiType: 'anthropic',
      },
      [
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'A' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'B' } },
      ],
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(chunkCallsOf(event).map((c) => c.text)).toEqual(['A', 'B']);
    const doneCalls = eventsOfType(event.sender.send, 'done');
    expect(doneCalls.length).toBe(1);
    expect(doneCalls[0].content).toBe('AB');
  });

  it('ai:generateTitle (anthropic): POST /messages, system hoisted, parses content[0].text', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ content: [{ type: 'text', text: 'My Title' }] }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:generateTitle')?.[1];
    expect(handler).toBeDefined();

    const title = await handler(null, {
      userMessage: 'Hello there',
      apiEndpoint: 'http://custom-endpoint:9000/v1',
      model: 'claude-3',
      systemPrompt: 'You are terse',
      apiKey: 'sk-ant-key',
      apiType: 'anthropic',
    });

    expect(title).toBe('My Title');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe('http://custom-endpoint:9000/v1/messages');
    expect(init.headers['x-api-key']).toBe('sk-ant-key');
    expect(init.headers).not.toHaveProperty('Authorization');

    const body = JSON.parse(init.body);
    expect(body.stream).toBe(false);
    // No maxTokens passed in this call and the title handler no longer caps
    // it, so buildAnthropicRequestBody applies its own 4096 default.
    expect(body.max_tokens).toBe(4096);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.system).toContain('You are terse');
    expect(body.system).toContain('Summarize this chat session');
    expect(body.messages).toEqual([{ role: 'user', content: 'Hello there' }]);
  });

  it('ai:getModels (anthropic): same /models listing, x-api-key auth header', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ data: [{ id: 'claude-3', name: 'Claude 3', owned_by: 'anthropic' }] }),
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:getModels')?.[1];
    expect(handler).toBeDefined();

    const result = await handler(null, 'http://localhost:8000/v1', 'sk-ant-key', 'anthropic');

    expect(result).toEqual([expect.objectContaining({ id: 'claude-3', name: 'Claude 3', ownedBy: 'anthropic' })]);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/models',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-api-key': 'sk-ant-key', 'anthropic-version': '2023-06-01' }),
      }),
    );
  });

  it('testConnection (anthropic): probes GET /models with x-api-key and returns ok + models', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve({ data: [{ id: 'claude-3', name: 'Claude 3', owned_by: 'anthropic' }] }) });
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:testConnection')?.[1];
    expect(handler).toBeDefined();

    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1', apiKey: 'sk-ant-key', apiType: 'anthropic' });

    expect(result.ok).toBe(true);
    expect(result.models).toEqual([expect.objectContaining({ id: 'claude-3', name: 'Claude 3', ownedBy: 'anthropic' })]);

    // First fetch = the GET /models probe with Anthropic auth
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; headers: Record<string, string> }];
    expect(url).toBe('http://localhost:8000/v1/models');
    expect(init.headers['x-api-key']).toBe('sk-ant-key');
    expect(init.headers).not.toHaveProperty('Authorization');
  });

  it('testConnection (anthropic): 401 still categorizes as auth-required', async () => {
    const fetchMock = vi.fn(() => Promise.resolve({ ok: false, status: 401, statusText: 'Unauthorized' }));
    vi.stubGlobal('fetch', fetchMock);

    const handler = mockIpcMain.handle.mock.calls.find((call: unknown[]) => call[0] === 'ai:testConnection')?.[1];
    const result = await handler(null, { apiEndpoint: 'http://localhost:8000/v1', apiType: 'anthropic' });

    expect(result.errorKind).toBe('auth-required');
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

  it('finite limits → max + 1 (the +1 reserves the final answer round)', () => {
    expect(computeTurnRoundBudget(new Map([['a', 8]]))).toBe(9);
    expect(computeTurnRoundBudget(new Map([['a', 2], ['b', 5]]))).toBe(6);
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
    registerAIHandlers();
    // The existing multi-round agentic tests assume unlimited calls —
    // override the shared empty-map default with srv-1 → 0. Individual
    // enforcement tests set their own scenario map inside the test.
    mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 0]]));
  });

  const getStreamHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:stream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

  const getAbortHandler = () =>
    mockIpcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'ai:abortStream')?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

  const openaiSse = (payloads: Array<Record<string, unknown>>): ReadableStream<Uint8Array> => {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        for (const payload of payloads) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
  };

  const basePayload = {
    sessionId: 's1',
    turnId: 'turn-1',
    messages: [{ role: 'user' as const, content: 'hi' }],
    apiEndpoint: 'http://localhost:8000/v1',
    temperature: 0.7,
    maxTokens: 1024,
    model: 'gpt-4',
  };

  describe('buildOpenAIRequestBody', () => {
    it('omits the tools key when no tools (byte-identical backward compat)', () => {
      const messages: AgenticMessage[] = [{ role: 'user', content: 'hi' }];
      expect(buildOpenAIRequestBody(messages, undefined, 'm', 0.7, 100)).not.toHaveProperty('tools');
      expect(buildOpenAIRequestBody(messages, [], 'm', 0.7, 100)).not.toHaveProperty('tools');
    });

    it('includes the tools key when tools are provided', () => {
      const messages: AgenticMessage[] = [{ role: 'user', content: 'hi' }];
      const tools: LlmTool[] = [
        { type: 'function', function: { name: 'srv__echo', parameters: { type: 'object' } } },
      ];
      const body = buildOpenAIRequestBody(messages, tools, 'm', 0.7, 100);
      expect(body.tools).toEqual(tools);
    });
  });

  describe('streamOnce', () => {
    it('OpenAI: text-only response → text with no toolCalls', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            { model: 'gpt-4o', choices: [{ delta: { content: 'Hello' } }] },
            { choices: [{ delta: { content: ' world' } }] },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        undefined,
        'http://localhost:8000/v1',
        'openai',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result).toEqual({ text: 'Hello world', model: 'gpt-4o', toolCalls: [] });
      // Every round emits live — there is no buffering left to hide a round.
      expect(send).toHaveBeenCalledWith({ type: 'text-delta', text: 'Hello' });
      expect(send).toHaveBeenCalledWith({ type: 'text-delta', text: ' world' });
    });

            it('OpenAI: accumulates tool_calls deltas by index', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_1', function: { name: 'srv__echo', arguments: '' } },
                    ],
                  },
                },
              ],
            },
            {
              choices: [
                { delta: { tool_calls: [{ index: 0, function: { arguments: '{\"a\":' } }] } },
              ],
            },
            {
              choices: [
                { delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] } },
              ],
            },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        [
          { type: 'function', function: { name: 'srv__echo', parameters: { type: 'object' } } },
        ],
        'http://localhost:8000/v1',
        'openai',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result.text).toBe('');
      expect(result.toolCalls).toEqual([{ id: 'call_1', name: 'srv__echo', arguments: '{"a":1}' }]);
      // The request body must carry the tools array
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
      expect(JSON.parse(init.body)).toHaveProperty('tools');
    });

    it('OpenAI: reasoning_content → thinking events, excluded from text', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            { choices: [{ delta: { reasoning_content: 'hmm…' } }] },
            { choices: [{ delta: { content: 'The answer' } }] },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        undefined,
        'http://localhost:8000/v1',
        'openai',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result.text).toBe('The answer');
      expect(send).toHaveBeenCalledWith({ type: 'thinking-start' });
      expect(send).toHaveBeenCalledWith({ type: 'thinking-end' });
    });

    it('OpenAI: inline <think>...</think> in content (split across deltas) is filtered like reasoning_content', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            { choices: [{ delta: { content: '<think>let me rea' } }] },
            { choices: [{ delta: { content: 'son about this</think>The final answer' } }] },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        undefined,
        'http://localhost:8000/v1',
        'openai',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result.text).toBe('The final answer');
      expect(send).toHaveBeenCalledWith({ type: 'thinking-start' });
      expect(send).toHaveBeenCalledWith({ type: 'thinking-end' });
      expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining('reason') }));
    });

    it('Anthropic: text + tool_use blocks → correct round result', async () => {
      const events = [
        { type: 'message_start', message: { id: 'msg_1', model: 'claude-3' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me check' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'srv__echo' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '1}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
        { type: 'message_stop' },
      ];
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const obj of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          controller.close();
        },
      });
      const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body }));
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        [
          { type: 'function', function: { name: 'srv__echo', parameters: { type: 'object' } } },
        ],
        'http://localhost:8000/v1',
        'anthropic',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result.text).toBe('Let me check');
      expect(result.model).toBe('claude-3');
      expect(result.toolCalls).toEqual([{ id: 'toolu_1', name: 'srv__echo', arguments: '{"a":1}' }]);
    });

    it('Anthropic: thinking_delta → thinking events', async () => {
      const events = [
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'thinking…' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
        { type: 'message_stop' },
      ];
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const obj of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
          controller.close();
        },
      });
      const fetchMock = vi.fn(() => Promise.resolve({ ok: true, body }));
      vi.stubGlobal('fetch', fetchMock);
      const send = vi.fn();
      const result = await runStreamOnce(
        's1',
        [{ role: 'user', content: 'hi' }],
        undefined,
        'http://localhost:8000/v1',
        'anthropic',
        undefined,
        'gpt-4',
        0.7,
        100,
        send,
        new AbortController(),
      );
      expect(result.text).toBe('done');
      expect(send).toHaveBeenCalledWith({ type: 'thinking-start' });
      expect(send).toHaveBeenCalledWith({ type: 'thinking-end' });
    });
  });

  describe('agentic loop (ai:stream)', () => {
    it('no tools → single round, no tool events', async () => {
      const fetchMock = vi.fn(() =>
        Promise.resolve({ ok: true, body: openaiSse([{ choices: [{ delta: { content: 'plain' } }] }]) }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(0);
      expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);
      expect(eventsOfType(event.sender.send, 'done')[0]).toMatchObject({ content: 'plain' });
    });

    it('one round of tool calls → two model rounds, tool events with display serverName', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('42');

      const fetchMock = vi.fn((url: string) => {
        if (url === 'http://localhost:8000/v1/chat/completions') {
          // Round 1: request the tool call; round 2: final text.
          return fetchMock.mock.calls.length === 1
            ? Promise.resolve({
                ok: true,
                body: openaiSse([
                  {
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{"a":1}' } },
                          ],
                        },
                      },
                    ],
                  },
                ]),
              })
            : Promise.resolve({ ok: true, body: openaiSse([{ choices: [{ delta: { content: 'final' } }] }]) });
        }
        return Promise.reject(new Error(`unexpected url ${url}`));
      });
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const callEvent = eventsOfType(event.sender.send, 'tool-call')[0];
      expect(callEvent).toEqual({
        type: 'tool-call',
        callId: 'call_1',
        toolName: 'echo', // the unqualified name (route.originalName) — NOT the qualified 'echo_server__echo'
        serverName: 'Echo Server', // display name — NOT the server UUID
      });
      const resultEvent = eventsOfType(event.sender.send, 'tool-result')[0];
      expect(resultEvent).toEqual(
        expect.objectContaining({ callId: 'call_1', serverName: 'Echo Server', status: 'done', result: '42' }),
      );
      expect(mockMcpManager.callTool).toHaveBeenCalledWith('echo_server__echo', { a: 1 });
      // Round 2 body carries the assistant tool_calls round + the tool result
      const [, init2] = fetchMock.mock.calls[1] as unknown as [string, { body: string }];
      const body2 = JSON.parse(init2.body);
      expect(body2.messages).toHaveLength(3);
      expect(body2.messages[1]).toMatchObject({ role: 'assistant', tool_calls: expect.any(Array) });
      expect(body2.messages[2]).toEqual({ role: 'tool', content: '42', tool_call_id: 'call_1' });
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'final' }));
    });

    it('intermediate (tool-calling) round text is streamed live but excluded from the answer', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('42');

      const fetchMock = vi.fn((url: string) => {
        if (url === 'http://localhost:8000/v1/chat/completions') {
          // Round 1: filler text + tool call (intermediate). Round 2: final text.
          return fetchMock.mock.calls.length === 1
            ? Promise.resolve({
                ok: true,
                body: openaiSse([
                  { choices: [{ delta: { content: 'A user is asking you to search.' } }] },
                  {
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{"q":"x"}' } },
                          ],
                        },
                      },
                    ],
                  },
                ]),
              })
            : Promise.resolve({ ok: true, body: openaiSse([{ choices: [{ delta: { content: 'final answer' } }] }]) });
        }
        return Promise.reject(new Error(`unexpected url ${url}`));
      });
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 250));

      const chunkCalls = eventsOfType(event.sender.send, 'text-delta');
      // A round cannot be classified before it ends, so its filler IS emitted
      // live — the renderer retracts it when the tool call for that round
      // lands (turnReducer.test.ts covers that rule).
      expect(chunkCalls.some((c) => c.text === 'A user is asking you to search.')).toBe(true);
      // The final answer streams live too...
      expect(chunkCalls.some((c) => c.text === 'final answer')).toBe(true);
      // ...and the answer the main process assembles excludes the filler, so
      // nothing but the final round is ever persisted.
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'final answer' }));
    });

    it('agentic loop: every round reports its thinking phase and streams live', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('42');

      const fetchMock = vi.fn((url: string) => {
        if (url === 'http://localhost:8000/v1/chat/completions') {
          return fetchMock.mock.calls.length === 1
            ? Promise.resolve({
                ok: true,
                body: openaiSse([
                  { choices: [{ delta: { reasoning_content: 'reasoning before tool' } }] },
                  {
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{}' } },
                          ],
                        },
                      },
                    ],
                  },
                ]),
              })
            : Promise.resolve({
                ok: true,
                body: openaiSse([
                  { choices: [{ delta: { reasoning_content: 'reasoning before answer' } }] },
                  { choices: [{ delta: { content: 'final answer' } }] },
                ]),
              });
        }
        return Promise.reject(new Error(`unexpected url ${url}`));
      });
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 250));

      // Both rounds reason before answering, and both say so as it happens —
      // nothing is withheld until the turn is over any more.
      expect(eventsOfType(event.sender.send, 'thinking-start')).toHaveLength(2);
      // Only the round that goes on to produce text closes its thinking phase.
      expect(eventsOfType(event.sender.send, 'thinking-end')).toHaveLength(1);
      // And the final answer streams live rather than arriving in one burst.
      const chunkCalls = eventsOfType(event.sender.send, 'text-delta');
      expect(chunkCalls.some((c) => c.text === 'final answer')).toBe(true);
    });

    it('OpenAI: reasoning_content and tool_calls in the SAME delta both take effect', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('42');

      const fetchMock = vi.fn((url: string) => {
        if (url === 'http://localhost:8000/v1/chat/completions') {
          return fetchMock.mock.calls.length === 1
            ? Promise.resolve({
                ok: true,
                // A backend that batches reasoning and the tool-call delta
                // into one SSE chunk — the `continue` bug used to drop the
                // tool_calls accumulation entirely for this delta.
                body: openaiSse([
                  {
                    choices: [
                      {
                        delta: {
                          reasoning_content: 'deciding to call the tool',
                          tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{}' } },
                          ],
                        },
                      },
                    ],
                  },
                ]),
              })
            : Promise.resolve({
                ok: true,
                body: openaiSse([{ choices: [{ delta: { content: 'final answer' } }] }]),
              });
        }
        return Promise.reject(new Error(`unexpected url ${url}`));
      });
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 250));

      expect(eventsOfType(event.sender.send, 'thinking-start').length).toBeGreaterThanOrEqual(1);
      const toolCallEvents = eventsOfType(event.sender.send, 'tool-call');
      expect(toolCallEvents).toHaveLength(1);
      expect(toolCallEvents[0]).toEqual(expect.objectContaining({ toolName: 'echo' }));
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'final answer' }));
    });

    it('tool error → error event sent, loop continues', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockRejectedValue(new Error('boom'));

      const fetchMock = vi.fn(() =>
        fetchMock.mock.calls.length === 1
          ? Promise.resolve({
              ok: true,
              body: openaiSse([
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{}' } },
                        ],
                      },
                    },
                  ],
                },
              ]),
            })
          : Promise.resolve({ ok: true, body: openaiSse([{ choices: [{ delta: { content: 'recovered' } }] }]) }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 250));
      const resultEvent = eventsOfType(event.sender.send, 'tool-result')[0];
      expect(resultEvent).toEqual(
        expect.objectContaining({ status: 'error', error: 'boom', serverName: 'Echo Server' }),
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [, init2] = fetchMock.mock.calls[1] as unknown as [string, { body: string }];
      const body2 = JSON.parse(init2.body);
      expect(body2.messages[2]).toEqual({ role: 'tool', content: '[Tool error] boom', tool_call_id: 'call_1' });
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'recovered' }));
    });

    it('default tool-call limit (8) → budget 9 rounds: 8 executed, 9th rejected with the limit message', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('x');
      // Explicit scenario limit (the describe default is unlimited).
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 8]]));

      // Every round requests another tool call → 8 run, and the 9th (the
      // +1 final-answer round of the derived budget) is rejected without
      // executing so the model can wrap up.
      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_n', function: { name: 'echo_server__echo', arguments: '{}' } },
                    ],
                  },
                },
              ],
            },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(fetchMock).toHaveBeenCalledTimes(9);
      expect(mockMcpManager.callTool).toHaveBeenCalledTimes(8);
      const results = eventsOfType(event.sender.send, 'tool-result');
      expect(results.filter((r) => r.status === 'done')).toHaveLength(8);
      const rejected = results.filter((r) => r.status === 'error');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].error).toBe(mcpToolCallLimitMessage('Echo Server', 8));
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toBeDefined();
    });

    it('0 = unlimited → the old fixed round cap is gone (11 model rounds)', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('x');
      // Describe default (srv-1 → 0) = unlimited — the budget is Infinity.

      // 10 tool-calling rounds, then a final text round: 11 model calls —
      // impossible under the old fixed 8-round cap.
      const fetchMock = vi.fn(() =>
        fetchMock.mock.calls.length <= 10
          ? Promise.resolve({
              ok: true,
              body: openaiSse([
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_n', function: { name: 'echo_server__echo', arguments: '{}' } },
                        ],
                      },
                    },
                  ],
                },
              ]),
            })
          : Promise.resolve({
              ok: true,
              body: openaiSse([{ choices: [{ delta: { content: 'unlimited final' } }] }]),
            }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 600));

      expect(fetchMock).toHaveBeenCalledTimes(11);
      expect(mockMcpManager.callTool).toHaveBeenCalledTimes(10);
      const results = eventsOfType(event.sender.send, 'tool-result');
      expect(results).toHaveLength(10);
      expect(results.every((r) => r.status === 'done')).toBe(true);
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'unlimited final' }));
    });

    it('custom raised limit (3) → budget 4 rounds: 3 executed, 4th rejected', async () => {
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('x');
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-1', 3]]));

      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_n', function: { name: 'echo_server__echo', arguments: '{}' } },
                    ],
                  },
                },
              ],
            },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 400));

      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(mockMcpManager.callTool).toHaveBeenCalledTimes(3);
      const results = eventsOfType(event.sender.send, 'tool-result');
      expect(results.filter((r) => r.status === 'done')).toHaveLength(3);
      const rejected = results.filter((r) => r.status === 'error');
      expect(rejected).toHaveLength(1);
      expect(rejected[0].error).toBe(mcpToolCallLimitMessage('Echo Server', 3));
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toBeDefined();
    });

    it('per-server limits are independent — parallel calls in one round count per server', async () => {
      const routeA = { serverId: 'srv-a', originalName: 'echo', name: 'Alpha' };
      const routeB = { serverId: 'srv-b', originalName: 'echo', name: 'Beta' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [
          { type: 'function', function: { name: 'alpha__echo', parameters: { type: 'object' } } },
          { type: 'function', function: { name: 'beta__echo', parameters: { type: 'object' } } },
        ],
        toolToServer: new Map([['alpha__echo', routeA], ['beta__echo', routeB]]),
      });
      mockMcpManager.callTool.mockResolvedValue('x');
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-a', 2], ['srv-b', 1]]));

      // Round 1: four PARALLEL calls ordered A, B, A, A. A allows 2 and B
      // allows 1 → exactly 3 execute; the 4th (A's third) is rejected with
      // A's limit message. Round 2: final text.
      const fetchMock = vi.fn(() =>
        fetchMock.mock.calls.length === 1
          ? Promise.resolve({
              ok: true,
              body: openaiSse([
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_a1', function: { name: 'alpha__echo', arguments: '{}' } },
                          { index: 1, id: 'call_b1', function: { name: 'beta__echo', arguments: '{}' } },
                          { index: 2, id: 'call_a2', function: { name: 'alpha__echo', arguments: '{}' } },
                          { index: 3, id: 'call_a3', function: { name: 'alpha__echo', arguments: '{}' } },
                        ],
                      },
                    },
                  ],
                },
              ]),
            })
          : Promise.resolve({
              ok: true,
              body: openaiSse([{ choices: [{ delta: { content: 'parallel final' } }] }]),
            }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mockMcpManager.callTool).toHaveBeenCalledTimes(3); // A×2 + B×1
      const results = eventsOfType(event.sender.send, 'tool-result');
      expect(results).toHaveLength(4);
      expect(results.filter((r) => r.status === 'done')).toHaveLength(3);
      const rejected = results.filter((r) => r.status === 'error');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toEqual(
        expect.objectContaining({
          callId: 'call_a3',
          serverName: 'Alpha',
          error: mcpToolCallLimitMessage('Alpha', 2),
        }),
      );
      const done = eventsOfType(event.sender.send, 'done')[0];
      expect(done).toEqual(expect.objectContaining({ content: 'parallel final' }));
    });

    it('rejected calls do not increment the counter', async () => {
      const route = { serverId: 'srv-a', originalName: 'echo', name: 'Alpha' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'alpha__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['alpha__echo', route]]),
      });
      mockMcpManager.callTool.mockResolvedValue('x');
      mockMcpManager.getToolCallLimits.mockReturnValue(new Map([['srv-a', 1]])); // budget 2

      // Round 1: two parallel A calls → the first executes, the second is
      // rejected (the counter stays at 1). Round 2: one A call → rejected
      // AGAIN, still over the limit.
      const fetchMock = vi.fn(() =>
        fetchMock.mock.calls.length === 1
          ? Promise.resolve({
              ok: true,
              body: openaiSse([
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_1', function: { name: 'alpha__echo', arguments: '{}' } },
                          { index: 1, id: 'call_2', function: { name: 'alpha__echo', arguments: '{}' } },
                        ],
                      },
                    },
                  ],
                },
              ]),
            })
          : Promise.resolve({
              ok: true,
              body: openaiSse([
                {
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          { index: 0, id: 'call_3', function: { name: 'alpha__echo', arguments: '{}' } },
                        ],
                      },
                    },
                  ],
                },
              ]),
            }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mockMcpManager.callTool).toHaveBeenCalledTimes(1); // only the first call ran
      const results = eventsOfType(event.sender.send, 'tool-result');
      expect(results.filter((r) => r.status === 'done')).toHaveLength(1);
      const rejected = results.filter((r) => r.status === 'error');
      expect(rejected).toHaveLength(2);
      expect(rejected.every((r) => r.error === mcpToolCallLimitMessage('Alpha', 1))).toBe(true);
      expect(eventsOfType(event.sender.send, 'done')).toHaveLength(1);
    });

    it('abort DURING an MCP tool call ends the turn — no result, no next round, no done', async () => {
      // The gap this covers: the abort handle used to be registered inside
      // streamOnce and released in its finally, so between rounds — exactly
      // where a tool call runs — Stop found nothing to abort and the main
      // process quietly finished the turn while the GUI looked stopped.
      const route = { serverId: 'srv-1', originalName: 'echo', name: 'Echo Server' };
      mockMcpManager.getLlmToolsBundle.mockReturnValue({
        tools: [{ type: 'function', function: { name: 'echo_server__echo', parameters: { type: 'object' } } }],
        toolToServer: new Map([['echo_server__echo', route]]),
      });

      // A tool that is still running when the user presses Stop.
      let releaseTool: (value: string) => void = () => {};
      mockMcpManager.callTool.mockImplementation(
        () => new Promise<string>((resolve) => { releaseTool = resolve; }),
      );

      const fetchMock = vi.fn(() =>
        Promise.resolve({
          ok: true,
          body: openaiSse([
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_1', function: { name: 'echo_server__echo', arguments: '{}' } },
                    ],
                  },
                },
              ],
            },
          ]),
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const abortHandler = getAbortHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 150));

      // The tool is in flight: the call was reported, the result was not.
      expect(eventsOfType(event.sender.send, 'tool-call')).toHaveLength(1);
      expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);

      abortHandler(null, { sessionId: 's1' });
      releaseTool('42');
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Neither the tool result nor a second round nor a completion follows.
      expect(eventsOfType(event.sender.send, 'tool-result')).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(eventsOfType(event.sender.send, 'done')).toHaveLength(0);
      expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
    });

    it('abort mid-round → no further rounds, no done/error events', async () => {
      // Round 1 opens an ENDLESS stream; aborting errors it with AbortError.
      let openController: ReadableStreamDefaultController<Uint8Array> | undefined;
      const fetchMock = vi.fn((url: string, options: RequestInit) => {
        if (fetchMock.mock.calls.length > 1) {
          // A second round must never start after the abort.
          return Promise.reject(new Error('unexpected second round'));
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            openController = controller;
          },
        });
        options.signal?.addEventListener('abort', () => {
          openController?.error(new DOMException('The operation was aborted.', 'AbortError'));
        });
        return Promise.resolve({ ok: true, body });
      });
      vi.stubGlobal('fetch', fetchMock);

      const handler = getStreamHandler();
      const abortHandler = getAbortHandler();
      const event = { sender: { send: vi.fn(), isDestroyed: () => false } };
      handler(event, basePayload);
      await new Promise((resolve) => setTimeout(resolve, 150));
      abortHandler(null, { sessionId: 's1' });
      await new Promise((resolve) => setTimeout(resolve, 150));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(eventsOfType(event.sender.send, 'done')).toHaveLength(0);
      expect(eventsOfType(event.sender.send, 'error')).toHaveLength(0);
    });
  });
});

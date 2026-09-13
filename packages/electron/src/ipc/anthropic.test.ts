import { describe, it, expect } from 'vitest';
import {
  anthropicAuthHeaders,
  buildAnthropicRequestBody,
  getAnthropicChatUrl,
  parseAnthropicSSEData,
  parseAnthropicTitleText,
  toAnthropicContent,
} from './anthropic.js';
import type { ChatContentPart, ChatMessage } from '../types.js';
import { ANTHROPIC_VERSION, DEFAULT_MODEL } from '@lrdchat/constants';

const textPart = (text: string): ChatContentPart => ({ type: 'text', text });
const imagePart = (url: string): ChatContentPart => ({ type: 'image_url', image_url: { url } });

const DATA_URL = 'data:image/png;base64,QUJDREVG';

describe('getAnthropicChatUrl', () => {
  it('appends /messages to the endpoint', () => {
    expect(getAnthropicChatUrl('http://localhost:8000/v1')).toBe('http://localhost:8000/v1/messages');
  });

  it('strips trailing slashes before appending /messages', () => {
    expect(getAnthropicChatUrl('http://localhost:8000/v1/')).toBe('http://localhost:8000/v1/messages');
    expect(getAnthropicChatUrl('http://localhost:8000/v1///')).toBe('http://localhost:8000/v1/messages');
  });

  it('falls back to the default endpoint when empty', () => {
    expect(getAnthropicChatUrl('')).toBe('http://localhost:8000/v1/messages');
  });
});

describe('anthropicAuthHeaders', () => {
  it('sends x-api-key + anthropic-version when a key is present', () => {
    expect(anthropicAuthHeaders('sk-ant-123')).toEqual({
      'anthropic-version': ANTHROPIC_VERSION,
      'x-api-key': 'sk-ant-123',
    });
  });

  it('sends only anthropic-version without a key (local backends)', () => {
    expect(anthropicAuthHeaders('')).toEqual({ 'anthropic-version': ANTHROPIC_VERSION });
    expect(anthropicAuthHeaders()).toEqual({ 'anthropic-version': ANTHROPIC_VERSION });
  });

  it('never sets Authorization (that is the OpenAI convention)', () => {
    expect(anthropicAuthHeaders('sk-ant-123')).not.toHaveProperty('Authorization');
  });
});

describe('toAnthropicContent', () => {
  it('passes plain strings through unchanged', () => {
    expect(toAnthropicContent('hello')).toBe('hello');
    expect(toAnthropicContent('')).toBe('');
  });

  it('converts a single text part to a text block', () => {
    expect(toAnthropicContent([textPart('hi')])).toEqual([{ type: 'text', text: 'hi' }]);
  });

  it('converts text + image parts to blocks (data URL → base64 source)', () => {
    const content = toAnthropicContent([textPart('caption'), imagePart(DATA_URL)]);
    expect(Array.isArray(content)).toBe(true);
    expect(content).toEqual([
      { type: 'text', text: 'caption' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJDREVG' } },
    ]);
  });

  it('converts a non-data-URL image part to a url source (best-effort)', () => {
    expect(toAnthropicContent([imagePart('https://example.com/cat.png')])).toEqual([
      { type: 'image', source: { type: 'url', url: 'https://example.com/cat.png' } },
    ]);
  });

  it('returns an empty string for an empty part list', () => {
    expect(toAnthropicContent([])).toBe('');
  });
});

describe('buildAnthropicRequestBody', () => {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'You are terse.' },
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'hi there' },
  ];

  it('hoists system messages into the top-level system field', () => {
    const body = buildAnthropicRequestBody({ messages, stream: true });
    expect(body.system).toBe('You are terse.');
    expect(body.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('joins multiple system messages with a blank line', () => {
    const body = buildAnthropicRequestBody({
      messages: [
        { role: 'system', content: 'rule one' },
        { role: 'system', content: 'rule two' },
        { role: 'user', content: 'hi' },
      ],
      stream: false,
    });
    expect(body.system).toBe('rule one\n\nrule two');
  });

  it('joins text parts of a system parts-content message', () => {
    const body = buildAnthropicRequestBody({
      messages: [
        { role: 'system', content: [textPart('a'), textPart('b')] },
        { role: 'user', content: 'hi' },
      ],
      stream: false,
    });
    expect(body.system).toBe('a\nb');
  });

  it('omits the system field when no system messages exist', () => {
    const body = buildAnthropicRequestBody({
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
    });
    expect(body.system).toBeUndefined();
    expect('system' in body).toBe(false);
  });

  it('always sends max_tokens (default 4096) and honours an explicit value', () => {
    expect(buildAnthropicRequestBody({ messages, stream: true }).max_tokens).toBe(4096);
    expect(buildAnthropicRequestBody({ messages, stream: true, maxTokens: 1234 }).max_tokens).toBe(1234);
  });

  it('defaults temperature to 0.7 and honours an explicit value', () => {
    expect(buildAnthropicRequestBody({ messages, stream: true }).temperature).toBe(0.7);
    expect(buildAnthropicRequestBody({ messages, stream: true, temperature: 0.2 }).temperature).toBe(0.2);
  });

  it('honours the stream flag', () => {
    expect(buildAnthropicRequestBody({ messages, stream: true }).stream).toBe(true);
    expect(buildAnthropicRequestBody({ messages, stream: false }).stream).toBe(false);
  });

  it('defaults the model to DEFAULT_MODEL when not provided', () => {
    expect(buildAnthropicRequestBody({ messages, stream: true }).model).toBe(DEFAULT_MODEL);
    expect(buildAnthropicRequestBody({ messages, stream: true, model: 'claude-3' }).model).toBe('claude-3');
  });

  it('converts user parts content into blocks inside the mapped messages', () => {
    const body = buildAnthropicRequestBody({
      messages: [{ role: 'user', content: [textPart('look'), imagePart(DATA_URL)] }],
      stream: true,
    });
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJDREVG' } },
    ]);
  });

  it('includes the tools key when non-empty tools are provided', () => {
    const tools = [
      { name: 'srv__echo', description: 'echoes', input_schema: { type: 'object', properties: {} } },
    ];
    const body = buildAnthropicRequestBody({
      model: 'claude-3',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      tools,
    });
    expect(body.tools).toEqual(tools);
  });

  it('omits the tools key when no tools (or an empty list) are provided', () => {
    const body = buildAnthropicRequestBody({ model: 'claude-3', messages: [{ role: 'user', content: 'hi' }], stream: true });
    expect(body).not.toHaveProperty('tools');
    const bodyEmpty = buildAnthropicRequestBody({
      model: 'claude-3',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      tools: [],
    });
    expect(bodyEmpty).not.toHaveProperty('tools');
  });

  it('maps agentic tool rounds: assistant tool_calls → tool_use blocks, tool role → tool_result', () => {
    const body = buildAnthropicRequestBody({
      model: 'claude-3',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'srv__echo', arguments: '{"msg":"yo"}' } }],
        },
        { role: 'tool', content: 'yo', tool_call_id: 'toolu_1' },
      ],
      stream: true,
    });
    expect(body.messages).toHaveLength(3);
    const assistant = body.messages[1];
    expect(assistant.role).toBe('assistant');
    expect(Array.isArray(assistant.content) && (assistant.content as Array<{ type: string }>).map((b) => b.type)).toEqual(['tool_use']);
    const user = body.messages[2];
    expect(user.role).toBe('user');
    expect(Array.isArray(user.content) && user.content).toEqual([
      { type: 'tool_result', tool_use_id: 'toolu_1', content: 'yo' },
    ]);
  });
});

describe('parseAnthropicSSEData', () => {
  it('extracts the model from message_start', () => {
    expect(
      parseAnthropicSSEData(
        JSON.stringify({ type: 'message_start', message: { id: 'msg_1', model: 'claude-3-5-sonnet' } }),
      ),
    ).toEqual({ model: 'claude-3-5-sonnet' });
  });

  it('returns an empty object for message_start without a model', () => {
    expect(parseAnthropicSSEData(JSON.stringify({ type: 'message_start', message: { id: 'msg_1' } }))).toEqual({});
  });

  it('extracts text from content_block_delta/text_delta', () => {
    expect(
      parseAnthropicSSEData(
        JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } }),
      ),
    ).toEqual({ textDelta: 'Hello' });
  });

  it('extracts thinking from content_block_delta/thinking_delta', () => {
    expect(
      parseAnthropicSSEData(
        JSON.stringify({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: 'hmm…' },
        }),
      ),
    ).toEqual({ thinkingDelta: 'hmm…' });
  });

  it('extracts tool arguments from content_block_delta/input_json_delta', () => {
    expect(
      parseAnthropicSSEData(
        JSON.stringify({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"a":' },
        }),
      ),
    ).toEqual({ toolUseArgsDelta: { index: 1, partialJson: '{"a":' } });
  });

  it('extracts toolUseStart from content_block_start for a tool_use block', () => {
    expect(
      parseAnthropicSSEData(
        JSON.stringify({
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'tool_use', id: 'toolu_01', name: 'get_weather' },
        }),
      ),
    ).toEqual({ toolUseStart: { index: 1, id: 'toolu_01', name: 'get_weather' } });
  });

  it('returns contentBlockStop for content_block_stop', () => {
    expect(parseAnthropicSSEData(JSON.stringify({ type: 'content_block_stop', index: 1 }))).toEqual({
      contentBlockStop: { index: 1 },
    });
  });

  it('extracts stopReason from message_delta', () => {
    expect(
      parseAnthropicSSEData(JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use' } })),
    ).toEqual({ stopReason: 'tool_use' });
  });

  it('returns an empty object for message_delta without a stop_reason', () => {
    expect(parseAnthropicSSEData(JSON.stringify({ type: 'message_delta', delta: {} }))).toEqual({});
  });

  it('returns null for unknown event types (error, non-tool content_block_start, …)', () => {
    expect(parseAnthropicSSEData(JSON.stringify({ type: 'error', error: { message: 'boom' } }))).toBeNull();
    expect(
      parseAnthropicSSEData(
        JSON.stringify({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        }),
      ),
    ).toBeNull();
    expect(
      parseAnthropicSSEData(
        JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'cyber_delta' } }),
      ),
    ).toBeNull();
  });

  it('returns stop:true for message_stop', () => {
    expect(parseAnthropicSSEData(JSON.stringify({ type: 'message_stop' }))).toEqual({ stop: true });
  });

  it('returns null for non-JSON data', () => {
    expect(parseAnthropicSSEData('not json')).toBeNull();
    expect(parseAnthropicSSEData('')).toBeNull();
  });

  it('returns null for non-object JSON', () => {
    expect(parseAnthropicSSEData('42')).toBeNull();
    expect(parseAnthropicSSEData('null')).toBeNull();
    expect(parseAnthropicSSEData('"string"')).toBeNull();
  });
});

describe('parseAnthropicTitleText', () => {
  it('extracts content[0].text from a non-streaming response body', () => {
    const body = {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'Chat about the moon' }],
      stop_reason: 'end_turn',
    };
    expect(parseAnthropicTitleText(body)).toBe('Chat about the moon');
  });

  it('returns an empty string for malformed bodies', () => {
    expect(parseAnthropicTitleText(undefined)).toBe('');
    expect(parseAnthropicTitleText(null)).toBe('');
    expect(parseAnthropicTitleText('plain')).toBe('');
    expect(parseAnthropicTitleText({})).toBe('');
    expect(parseAnthropicTitleText({ content: 'nope' })).toBe('');
    expect(parseAnthropicTitleText({ content: [] })).toBe('');
    expect(parseAnthropicTitleText({ content: [42] })).toBe('');
    expect(parseAnthropicTitleText({ content: [{ type: 'text' }] })).toBe('');
  });
});

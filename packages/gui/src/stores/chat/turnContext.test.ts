import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FileData, Message, PrepareAttachmentsRequest } from '../../types';
import { setEventsChannel } from '../../test/eventsChannel';
import { buildTurnContext, persistAttachments } from './turnContext';

const pdf = (name = 'doc.pdf'): FileData => ({ name, mimeType: 'application/pdf', data: new TextEncoder().encode('%PDF') });
const msg = (id: string, role: Message['role'], content: string): Message =>
  ({ id, sessionId: 's1', role, content, createdAt: 1 }) as Message;

const channel = {
  addAttachment: vi.fn(),
  getMessages: vi.fn(),
  prepareAttachments: vi.fn(),
  getFile: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  channel.getMessages.mockResolvedValue([]);
  channel.prepareAttachments.mockImplementation(async (req: PrepareAttachmentsRequest) => req.ids.map((id) => ({ id })));
  setEventsChannel(channel);
});

const build = (over: Partial<Parameters<typeof buildTurnContext>[0]> = {}) =>
  buildTurnContext({
    sessionId: 's1',
    userId: 'u2',
    content: 'Now',
    attachments: undefined,
    paired: [],
    exposeLocalPaths: true,
    fallbackMessages: [],
    onPreparingChange: vi.fn(),
    ...over,
  });

describe('persistAttachments', () => {
  it('does nothing without attachments', async () => {
    expect(await persistAttachments('u1', undefined)).toEqual([]);
    expect(await persistAttachments('u1', [])).toEqual([]);
    expect(channel.addAttachment).not.toHaveBeenCalled();
  });

  it('pairs each file with ITS row, so a failed persist cannot shift the pairing', async () => {
    const [a, b, c] = [pdf('a.pdf'), pdf('b.pdf'), pdf('c.pdf')];
    channel.addAttachment
      .mockResolvedValueOnce({ id: 'att-a' })
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce({ id: 'att-c' });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const paired = await persistAttachments('u1', [a, b, c]);

    expect(paired.map((p) => [p.file.name, p.meta?.id ?? null])).toEqual([
      ['a.pdf', 'att-a'],
      ['b.pdf', null],
      ['c.pdf', 'att-c'],
    ]);
  });
});

describe('buildTurnContext', () => {
  it('builds history from the DB: user/assistant rows only, the current user turn carrying this send\'s content', async () => {
    channel.getMessages.mockResolvedValue([
      msg('u0', 'user', 'Earlier'),
      msg('a0', 'assistant', 'Reply'),
      msg('x0', 'system', '⏹ Generation stopped'),
      msg('u2', 'user', 'stale db copy'),
    ]);

    const { history, preparedTools } = await build();

    expect(history).toEqual([
      { role: 'user', content: 'Earlier' },
      { role: 'assistant', content: 'Reply' },
      { role: 'user', content: 'Now' },
    ]);
    expect(preparedTools).toEqual([]);
    expect(channel.prepareAttachments).not.toHaveBeenCalled(); // no attachments anywhere → no round trip
  });

  it('asks the main process about every attachment in the session once, toggling the preparing flag around it', async () => {
    channel.getMessages.mockResolvedValue([
      { ...msg('u0', 'user', 'Earlier'), attachments: [{ id: 'old-att', messageId: 'u0', filename: 'o.pdf', mimeType: 'application/pdf', size: 1 }] },
      msg('u2', 'user', 'Now'),
    ]);
    channel.getFile.mockResolvedValue(null);
    const onPreparingChange = vi.fn();

    await build({ paired: [{ file: pdf(), meta: { id: 'new-att' } as never }], attachments: [pdf()], onPreparingChange });

    expect(channel.prepareAttachments).toHaveBeenCalledTimes(1);
    expect(channel.prepareAttachments.mock.calls[0][0].ids.sort()).toEqual(['new-att', 'old-att']);
    expect(onPreparingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('turns an extraction into a tool chip, and a failed extraction into an error chip', async () => {
    channel.getMessages.mockResolvedValue([msg('u2', 'user', 'Now')]);
    channel.prepareAttachments.mockResolvedValue([
      { id: 'a', toolName: 'Extract', serverName: 'Tika', extractedText: 'hello' },
      { id: 'b', toolName: 'Extract', serverName: 'Tika', error: 'exploded' },
      { id: 'c' }, // no tool involved → no chip
    ]);

    const { preparedTools } = await build({
      paired: ['a', 'b', 'c'].map((id) => ({ file: pdf(id), meta: { id } as never })),
      attachments: [pdf('a'), pdf('b'), pdf('c')],
    });

    expect(preparedTools).toEqual([
      { callId: 'prepare-a', toolName: 'Extract', serverName: 'Tika', status: 'done', result: 'hello' },
      { callId: 'prepare-b', toolName: 'Extract', serverName: 'Tika', status: 'error', error: 'exploded' },
    ]);
  });

  it('degrades to plain placeholders when preparation fails outright, and still clears the preparing flag', async () => {
    channel.getMessages.mockResolvedValue([msg('u2', 'user', 'Now')]);
    channel.prepareAttachments.mockRejectedValue(new Error('worker gone'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const onPreparingChange = vi.fn();

    const { history, preparedTools } = await build({
      paired: [{ file: pdf(), meta: { id: 'a' } as never }],
      attachments: [pdf()],
      onPreparingChange,
    });

    expect(history).toHaveLength(1);
    expect(preparedTools).toEqual([]);
    expect(onPreparingChange.mock.calls).toEqual([[true], [false]]);
  });

  it('falls back to the cached list when the DB read fails', async () => {
    channel.getMessages.mockRejectedValue(new Error('db gone'));

    const { history } = await build({
      fallbackMessages: [msg('u0', 'user', 'Cached q'), msg('a0', 'assistant', 'Cached a'), msg('x', 'system', 'marker')],
    });

    expect(history).toEqual([
      { role: 'user', content: 'Cached q' },
      { role: 'assistant', content: 'Cached a' },
    ]);
  });

  it('falls back to the single current message when there is nothing else', async () => {
    channel.getMessages.mockRejectedValue(new Error('db gone'));
    const { history } = await build();
    expect(history).toEqual([{ role: 'user', content: 'Now' }]);
  });
});

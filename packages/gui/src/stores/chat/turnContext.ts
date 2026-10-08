import { eventsChannel } from '../../utils/eventsChannel';
import { buildContentParts, buildStoredContentParts, type PreparedAttachment } from '../../utils/contentParts';
import type { ToolBlock } from '../../utils/turnReducer';
import type { AttachmentMeta, ChatMessage, FileData, Message } from '../../types';

/** A file staged for this turn, paired with the row it was persisted as. */
export interface PairedAttachment {
  file: FileData;
  meta: AttachmentMeta | null;
}

/** What the model is sent, plus the tool chips preparation produced. */
export interface TurnContext {
  history: ChatMessage[];
  /** Tool blocks for MCP extraction that ran before the stream opened. */
  preparedTools: Array<Omit<ToolBlock, 'kind' | 'round'>>;
}

/**
 * Persists this turn's attachments against the user message.
 *
 * Each file is paired with its row explicitly rather than zipping two arrays
 * by index: a failed persist would otherwise shift the pairing and
 * mis-attribute extracted text to the wrong attachment.
 */
export const persistAttachments = async (
  userId: string,
  attachments: FileData[] | undefined,
): Promise<PairedAttachment[]> => {
  if (!attachments || attachments.length === 0) return [];
  const paired: PairedAttachment[] = [];
  for (const file of attachments) {
    try {
      paired.push({ file, meta: await eventsChannel().addAttachment(userId, file) });
    } catch (e) {
      console.error('Failed to persist attachment:', e);
      paired.push({ file, meta: null });
    }
  }
  return paired;
};

/**
 * Builds the message history for a turn: re-reads the session from SQLite
 * (the source of truth) and rebuilds every turn's attachments as multimodal
 * content parts, because the model is stateless.
 *
 * Attachment preparation (`files:prepare`) happens here too — it is the one
 * point where every attachment id in the session is in hand, current turn
 * included, so a single round-trip serves the new turn and the rebuilt
 * history alike.
 */
export const buildTurnContext = async ({
  sessionId,
  userId,
  content,
  attachments,
  paired,
  exposeLocalPaths,
  fallbackMessages,
  onPreparingChange,
}: {
  sessionId: string;
  userId: string;
  content: string;
  attachments: FileData[] | undefined;
  paired: PairedAttachment[];
  exposeLocalPaths: boolean;
  /** Used only if the DB read fails — the last cached read of the list. */
  fallbackMessages: Message[];
  onPreparingChange: (preparing: boolean) => void;
}): Promise<TurnContext> => {
  const attachmentIds = paired.map((p) => p.meta?.id ?? null);
  const preparedTools: TurnContext['preparedTools'] = [];
  let prepared = new Map<string, PreparedAttachment>();
  let history: ChatMessage[];

  try {
    const dbMessages = await eventsChannel().getMessages(sessionId);
    // The current turn's ids come from the rows just written, not from the
    // re-read: they are authoritative here, and relying on getMessages to
    // round-trip them would silently skip preparation if it did not.
    const ids = [
      ...new Set([
        ...paired.map((p) => p.meta?.id).filter((id): id is string => Boolean(id)),
        ...dbMessages.flatMap((m) => (m.attachments ?? []).map((a) => a.id)),
      ]),
    ];

    if (ids.length > 0) {
      try {
        onPreparingChange(true);
        const sourcePaths: Record<string, string> = {};
        for (const { file, meta } of paired) {
          if (meta && file.sourcePath) sourcePaths[meta.id] = file.sourcePath;
        }
        const results = (await eventsChannel().prepareAttachments({ ids, sourcePaths, exposeLocalPaths })) ?? [];
        prepared = new Map(results.map((r) => [r.id, r]));
        // Pre-processing runs before the stream opens, so it never passes
        // through the agentic loop. Without these chips the user sees no sign
        // that Tika (or any other server) was used on their document.
        for (const r of results) {
          if (!r.toolName) continue;
          preparedTools.push({
            callId: `prepare-${r.id}`,
            toolName: r.toolName,
            serverName: r.serverName ?? 'MCP',
            status: r.error ? 'error' : 'done',
            ...(r.error ? { error: r.error } : {}),
            ...(r.extractedText ? { result: r.extractedText } : {}),
          });
        }
      } catch (e) {
        // Degrade to the plain placeholders rather than failing the send.
        console.error('Attachment preparation failed:', e);
      } finally {
        onPreparingChange(false);
      }
    }

    history = [];
    for (const m of dbMessages) {
      if (m.role !== 'user' && m.role !== 'assistant') continue;
      if (m.id === userId) {
        history.push({ role: m.role, content: buildContentParts(content, attachments, prepared, attachmentIds) });
      } else if (m.attachments && m.attachments.length > 0) {
        history.push({ role: m.role, content: await buildStoredContentParts(m, (id) => eventsChannel().getFile(id), prepared) });
      } else {
        history.push({ role: m.role, content: m.content });
      }
    }
  } catch {
    history = fallbackMessages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  }

  if (history.length === 0) {
    history = [{ role: 'user', content: buildContentParts(content, attachments, prepared, attachmentIds) }];
  }

  return { history, preparedTools };
};

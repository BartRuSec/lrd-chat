import { FAILED_MARKER, STOPPED_MARKER } from '@lrd-chat/shared/constants';
import type { ChatMessage, Message } from '../types';

/** Per-result cap in the retry suffix — a turn can hold many 20k-char results. */
const RESULT_CAP = 4000;

export interface RetryableTurn {
  /** The user row the failed/stopped turn answered — stays untouched. */
  userMessage: Message;
  /** The partial assistant row (with its tool chips), if the turn got that far. */
  partial: Message | null;
  /** First row after the user message: everything from here on is discarded by a retry. */
  deleteFromId: string;
}

const isFailureMarker = (m: Message): boolean =>
  m.role === 'system' && (m.content === FAILED_MARKER || m.content === STOPPED_MARKER);

/**
 * The turn a Retry would redo: the session must END with a failed/stopped
 * marker, optionally preceded by that turn's partial assistant row, preceded
 * by the user message it answered. Anything else (a normal finished turn, a
 * trailing user row, no markers) is not retryable.
 */
export const findRetryableTurn = (messages: Message[]): RetryableTurn | null => {
  const last = messages[messages.length - 1];
  if (!last || !isFailureMarker(last)) return null;
  let i = messages.length - 2;
  let partial: Message | null = null;
  if (i >= 0 && messages[i].role === 'assistant') {
    partial = messages[i];
    i -= 1;
  }
  const userMessage = i >= 0 ? messages[i] : undefined;
  if (!userMessage || userMessage.role !== 'user') return null;
  return { userMessage, partial, deleteFromId: messages[i + 1].id };
};

/**
 * Model-only text appended to the retried user message so the model reuses
 * the tool results the interrupted attempt already obtained instead of
 * repeating the calls. Never stored. Failed/interrupted calls are left out so
 * the model may retry them. `undefined` when there is nothing to reuse.
 */
export const buildRetrySuffix = (partial: Message | null): string | undefined => {
  const done = (partial?.toolCalls ?? []).filter((t) => t.status === 'done' && t.result);
  if (done.length === 0) return undefined;
  const lines = [
    '',
    '[Your previous attempt at answering this was interrupted. Tool results it already obtained are below — do not repeat those calls; use them and finish the answer.]',
  ];
  for (const t of done) {
    const result = t.result ?? '';
    const text = result.length > RESULT_CAP ? `${result.slice(0, RESULT_CAP)}\n[... truncated ...]` : result;
    lines.push('', `[${t.serverName} / ${t.toolName}]`, text);
  }
  return lines.join('\n');
};

/** Returns a copy of `history` with `text` appended to its last user message. */
export const appendToLastUserMessage = (history: ChatMessage[], text: string): ChatMessage[] => {
  const idx = history.map((m) => m.role).lastIndexOf('user');
  if (idx < 0) return history;
  const target = history[idx];
  const content =
    typeof target.content === 'string'
      ? target.content + text
      : [...target.content, { type: 'text' as const, text }];
  return history.map((m, i) => (i === idx ? { ...m, content } : m));
};

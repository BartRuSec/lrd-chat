import { isNewChatName } from '@lrd-chat/shared/constants';
import type { StreamEvent } from '@lrd-chat/shared/stream';
import { classifySession } from '../classification/classification.js';
import { getMessages } from '../messages/messages.js';
import type { Message } from '../types.js';
import { getSession, renameSession, generateSessionTitle, generateHeuristicTitle } from '../sessions/sessions.js';
import { notifier } from '../notify/notify.js';
import { createLogger } from '../logging/logging.js';

const log = createLogger('turns');

/**
 * AI title from the opening exchange (including its tool calls), or null when
 * the model is unavailable or unhelpful (too short to be a title) — the caller
 * falls back to a heuristic.
 */
const aiTitle = async (messages: Message[]): Promise<string | null> => {
  try {
    const title = await generateSessionTitle({ messages, mode: 'initial' });
    return title && title.length >= 2 ? title : null;
  } catch {
    return null;
  }
};

/**
 * Post-turn work for a SUCCESSFUL turn: give a still-"New Chat" session an
 * AI-generated title (heuristic fallback) and trigger embedding-based
 * category auto-classification — only after a turn actually succeeded, so a
 * failed first message never renames or classifies anything.
 *
 * Both are gated on `isNewChatName(session.name)` — the title staying
 * "New Chat"-like is, in practice, "this is still the first exchange" (the
 * heuristic fallback almost always renames it away on the first successful
 * turn), so this one guard doubles as classification's "only once per
 * session" gate — no separate "already attempted" column needed.
 * Classification does NOT wait on titling's success; they just share this
 * trigger.
 *
 * Runs in the main process so it completes even when the window that started
 * the turn has gone. Never throws.
 */
export const runPostTurnWork = async (sessionId: string, emit: (event: StreamEvent) => void): Promise<void> => {
  try {
    const session = getSession(sessionId);
    if (!session || !isNewChatName(session.name)) return;

    const messages = getMessages(sessionId);
    // A tool-only turn persists an assistant row with empty text — skip those so
    // classification still gets the latest real answer.
    const aiMsg = [...messages].reverse().find((m) => m.role === 'assistant' && m.content.trim() !== '')?.content ?? '';
    const userMsg = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    if (!userMsg) return;

    void classifySession({ sessionId, userMsg, aiMsg }).then((result) => {
      if (result.outcome === 'classified' && result.categoryId) {
        // `classifySession` already broadcast `sessions` + `categories`; the
        // renderer only needs the id to expand a possibly-collapsed category.
        emit({ type: 'session-categorized', categoryId: result.categoryId });
      }
    });

    // Title first comes from AI generation (what the session is about). When
    // AI is unavailable or unhelpful, fall back to a language-agnostic
    // heuristic on the user's own message — so a session with no assistant
    // reply still gets a sensible name.
    const candidate = (await aiTitle(messages)) ?? generateHeuristicTitle(userMsg);
    if (!candidate || candidate === 'New Chat') return;
    // The AI call takes a while — don't overwrite a name the user set meanwhile.
    const current = getSession(sessionId);
    if (!current || !isNewChatName(current.name)) return;
    renameSession(sessionId, candidate);
    notifier.notifyChanged('sessions');
  } catch (error) {
    log.error(`Post-turn work failed for session ${sessionId}:`, error);
  }
};

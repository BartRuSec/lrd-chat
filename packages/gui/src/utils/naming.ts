import type { Session } from '../types';

/**
 * Next number for a session created via the "+" button.
 * Counts only names matching /^New Chat #\d+$/ — never the plain 'New Chat'
 * name (hidden pending sessions) and never renamed titles.
 */
export const nextNewChatNumber = (sessions: Session[]): number =>
  sessions.filter((s) => /^New Chat #\d+$/.test(s.name)).length + 1;

/**
 * True for sessions eligible for AI/heuristic auto-naming:
 * the deferred 'New Chat' session and numbered "+" chats.
 */
export const isNewChatName = (name: string): boolean =>
  name === 'New Chat' || /^New Chat #\d+$/.test(name);
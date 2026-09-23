import type { Session } from '../types';

/**
 * Next number for a newly created "New Chat" session — used by both the "+"
 * button and deferred (first-message) creation, so every new session is
 * named "New Chat #N" regardless of which path created it.
 * Counts only names matching /^New Chat #\d+$/ — never renamed titles.
 */
export const nextNewChatNumber = (sessions: Session[]): number =>
  sessions.filter((s) => /^New Chat #\d+$/.test(s.name)).length + 1;

/**
 * True for sessions eligible for AI/heuristic auto-naming:
 * the deferred 'New Chat' session and numbered "+" chats.
 */
export const isNewChatName = (name: string): boolean =>
  name === 'New Chat' || /^New Chat #\d+$/.test(name);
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

const FORK_SUFFIX_RE = /\s\((fork|split)(?: \d+)?\)$/;

/**
 * Name for a session forked/split off `sourceName`: "<source> (fork)" /
 * "(split)", incrementing to "(fork 2)", "(fork 3)", ... if that exact name
 * is already taken. Strips any existing trailing "(fork...)"/"(split...)"
 * suffix from `sourceName` first, so forking a fork gives "X (fork 2)"
 * rather than nesting into "X (fork) (fork)".
 */
export const nextForkName = (
  sessions: Session[],
  sourceName: string,
  suffix: 'fork' | 'split'
): string => {
  const base = sourceName.replace(FORK_SUFFIX_RE, '');
  const plain = `${base} (${suffix})`;
  if (!sessions.some((s) => s.name === plain)) return plain;
  let n = 2;
  while (sessions.some((s) => s.name === `${base} (${suffix} ${n})`)) n++;
  return `${base} (${suffix} ${n})`;
};
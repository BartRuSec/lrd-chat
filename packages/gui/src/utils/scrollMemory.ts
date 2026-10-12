/**
 * Per-session scroll position, kept in localStorage so reopening the window
 * (or restarting the app) returns to where the user was reading. Pure UI
 * state — the backend knows nothing about it. `null`/absent means "at the
 * bottom" (the default, followed live), so only a user who scrolled up to
 * read history leaves an entry. Every access is guarded: storage can be
 * missing or blocked, and the UI must work without it.
 */

const STORAGE_KEY = 'lrd-chat-scroll';
/** Entries kept — oldest-touched are dropped so the map cannot grow forever. */
const MAX_ENTRIES = 200;

const read = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
};

/** The saved scrollTop for a session, or `null` when it should open at the bottom. */
export const getScrollPosition = (sessionId: string): number | null => {
  const top = read()[sessionId];
  return typeof top === 'number' && Number.isFinite(top) && top >= 0 ? top : null;
};

/** Saves `scrollTop` for a session; `null` clears it (back at the bottom). */
export const setScrollPosition = (sessionId: string, scrollTop: number | null): void => {
  try {
    const map = read();
    delete map[sessionId]; // re-insert last → most recently touched
    if (scrollTop !== null) map[sessionId] = Math.round(scrollTop);
    const keys = Object.keys(map);
    for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete map[stale];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable — scroll memory is a convenience, never an error.
  }
};

/**
 * Move the item at `from` to insertion index `to` (indices in the list with
 * the item already removed). Returns a new array; out-of-range or equal
 * indices return a plain copy (no-op).
 */
export const reorderList = <T,>(list: readonly T[], from: number, to: number): T[] => {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) {
    return [...list];
  }
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

import { test, expect } from './helpers/test';
import type { Page } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * Session tree UX — collapse/expand, session DnD (move/reorder) and the
 * 16px/32px sidebar alignment. Mock profile.
 *
 * Data is seeded through the mock `window.electron` (page.evaluate) and
 * user flows run through the real UI. Session DnD dispatches in-page
 * DragEvent/DataTransfer pairs (the same pattern as dragCategory in
 * session-categories.spec.ts); `clientY` picks the target row's insertion
 * edge (top half / bottom half), `null` = target midpoint.
 */

const seedSession = async (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => {
    const electron = (window as unknown as {
      electron: { createSession: (n: string, m: string) => Promise<{ id: string }> };
    }).electron;
    return electron.createSession(n, '').then((s) => s.id);
  }, name);

const seedCategory = async (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => {
    const electron = (window as unknown as {
      electron: { createCategory: (n: string) => Promise<{ id: string }> };
    }).electron;
    return electron.createCategory(n).then((c) => c.id);
  }, name);

const assignSession = async (page: Page, sessionId: string, categoryId: string | null): Promise<void> =>
  page.evaluate(
    ([sid, cid]) => {
      const electron = (window as unknown as {
        electron: { setSessionCategory: (sid: string, cid: string | null) => Promise<unknown> };
      }).electron;
      return electron.setSessionCategory(sid, cid) as Promise<void>;
    },
    [sessionId, categoryId] as [string, string | null],
  );

const sessionCategory = async (page: Page, sessionId: string): Promise<string | null> =>
  page.evaluate((sid) => {
    const electron = (window as unknown as {
      electron: { _sessions: Array<{ id: string; categoryId: string | null }> };
    }).electron;
    return electron._sessions.find((s) => s.id === sid)?.categoryId ?? null;
  }, sessionId);

/** The sidebar list in document order: top-level rows first, then each
 *  category block (header + its rows). */
const listOrder = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(
      document.querySelectorAll('[data-testid^="category-row-"], [data-testid^="session-row-"]'),
    ).map((el) => (el as HTMLElement).dataset.testid ?? ''),
  );

/** Dispatches a native HTML5 drag of `session-row-<srcRowId>` onto any
 *  `[data-testid="<dstTestId>"]` element. `clientY` places the drop on the
 *  target's insertion edge (e.g. the top half) — `null` uses the midpoint. */
const dragSession = async (
  page: Page,
  srcRowId: string,
  dstTestId: string,
  clientY: number | null,
): Promise<void> => {
  const dragHandle = await page.evaluateHandle(
    async ({ src, dst, y }) => {
      const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const source = document.querySelector(`[data-testid="session-row-${src}"]`);
      const target = document.querySelector(`[data-testid="${dst}"]`);
      if (!source || !target) throw new Error(`drag targets missing: ${src} / ${dst}`);
      const dataTransfer = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
      // Let React flush the drag state before the next dispatch — consecutive
      // dispatches in one tick would hit a stale handler closure.
      await wait(50);
      const rect = target.getBoundingClientRect();
      const clientY = y ?? rect.top + rect.height / 2;
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientY }));
      await wait(50);
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientY }));
      source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
    },
    { src: srcRowId, dst: dstTestId, y: clientY },
  );
  // evaluateHandle pins the drag Promise as a DevTools remote object — a bare
  // page.evaluate leaves it unowned, so V8 GC can collect it mid-flight under
  // load (CDP 'Promise was collected', misreported as 'context was destroyed').
  await dragHandle.evaluate((p) => p);
  await dragHandle.dispose();
};

test.describe('Session Tree UX', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  test('collapse hides a category\'s sessions; expanding restores them', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    // setSessionCategory places the chat at the START of the category, so the
    // chat assigned last is on top: assigning b then a gives [a, b].
    const bId = await seedSession(page, 'chat b');
    const aId = await seedSession(page, 'chat a');
    await assignSession(page, bId, categoryId);
    await assignSession(page, aId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
    ]);

    // Collapse: both rows leave the list, the header stays (aria flips).
    await page.getByRole('button', { name: 'Collapse category Work' }).click();
    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`]);
    await expect(page.getByRole('button', { name: 'Expand category Work' })).toBeVisible();

    // Expand: rows return in their original order.
    await page.getByRole('button', { name: 'Expand category Work' }).click();
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
    ]);
    await expect(page.getByRole('button', { name: 'Collapse category Work' })).toBeVisible();
  });

  test('collapse state persists across a reload', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    const aId = await seedSession(page, 'chat a');
    await assignSession(page, aId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await page.getByRole('button', { name: 'Collapse category Work' }).click();
    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`]);

    // Reload: still collapsed (the flag rides `categories.collapsed`, v12).
    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`]);
    await expect(page.getByRole('button', { name: 'Expand category Work' })).toBeVisible();

    // Expand + reload: still expanded.
    await page.getByRole('button', { name: 'Expand category Work' }).click();
    await expect.poll(() => listOrder(page)).toContain(`session-row-${aId}`);
    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
    ]);
  });

  test('headers align with top-level rows (16px); in-category rows indent to 32px', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    const topId = await seedSession(page, 'top level');
    const inId = await seedSession(page, 'in category');
    await assignSession(page, inId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    // Default ListItemButton gutter (16px) for the header AND top-level
    // rows; pl: 8 (8 × 4px theme unit = 32px) for in-category rows.
    await expect(page.locator(`[data-testid="session-row-${topId}"]`)).toHaveCSS('padding-left', '16px');
    await expect(page.locator(`[data-testid="category-row-${categoryId}"]`)).toHaveCSS('padding-left', '16px');
    await expect(page.locator(`[data-testid="session-row-${inId}"]`)).toHaveCSS('padding-left', '32px');
  });

  test('dragging a session onto a category header moves it to the end of the category', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    const existingId = await seedSession(page, 'existing');
    const movedId = await seedSession(page, 'moved');
    await assignSession(page, existingId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await dragSession(page, movedId, `category-row-${categoryId}`, null);

    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${existingId}`,
      `session-row-${movedId}`,
    ]);
    expect(await sessionCategory(page, movedId)).toBe(categoryId);
    await expect(page.getByTestId('toast')).toContainText('Chat moved to category');
  });

  test('dragging a session onto a session row inside a category inserts at the edge', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    const aId = await seedSession(page, 'chat a');
    const bId = await seedSession(page, 'chat b');
    const cId = await seedSession(page, 'chat c');
    // Last assigned lands on top: b then a displays [a, b].
    await assignSession(page, bId, categoryId);
    await assignSession(page, aId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    // TOP half of B: C inserts between A and B (cross-list move).
    const topHalf = (await page.locator(`[data-testid="session-row-${bId}"]`).boundingBox())!;
    await dragSession(page, cId, `session-row-${bId}`, topHalf.y + 2);
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
      `session-row-${cId}`,
      `session-row-${bId}`,
    ]);

    // BOTTOM half of B: C lands after B (now a same-list reorder).
    const bottomHalf = (await page.locator(`[data-testid="session-row-${bId}"]`).boundingBox())!;
    await dragSession(page, cId, `session-row-${bId}`, bottomHalf.y + bottomHalf.height - 2);
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
      `session-row-${cId}`,
    ]);
  });

  test('dragging a session out of a category to a top-level row moves it to top level', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    const topId = await seedSession(page, 'top level');
    const movedId = await seedSession(page, 'moved');
    await assignSession(page, movedId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    const box = (await page.locator(`[data-testid="session-row-${topId}"]`).boundingBox())!;
    await dragSession(page, movedId, `session-row-${topId}`, box.y + box.height - 2);

    await expect.poll(() => listOrder(page)).toEqual([
      `session-row-${topId}`,
      `session-row-${movedId}`,
      `category-row-${categoryId}`,
    ]);
    expect(await sessionCategory(page, movedId)).toBe(null);
    await expect(page.getByTestId('toast')).toContainText('Chat moved to top level');
  });

  test('dragging a session out of a category onto the empty top-level drop zone moves it to top level', async ({ page }) => {
    // No top-level session is seeded — the ONLY way to reach the top level
    // via drag-and-drop is the always-present fallback drop zone.
    const categoryId = await seedCategory(page, 'Work');
    const movedId = await seedSession(page, 'moved');
    await assignSession(page, movedId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await expect(page.getByTestId('top-level-drop-zone')).toBeVisible();
    await dragSession(page, movedId, 'top-level-drop-zone', null);

    await expect.poll(() => listOrder(page)).toEqual([
      `session-row-${movedId}`,
      `category-row-${categoryId}`,
    ]);
    expect(await sessionCategory(page, movedId)).toBe(null);
    await expect(page.getByTestId('toast')).toContainText('Chat moved to top level');
    // Moving the last category session out empties it — the drop zone
    // disappears now that a top-level row exists again.
    await expect(page.getByTestId('top-level-drop-zone')).not.toBeVisible();
  });

  test('in-category sessions can be drag-reordered', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    // Seed order a → b: the category displays [b, a] (unshift + append).
    const aId = await seedSession(page, 'chat a');
    const bId = await seedSession(page, 'chat b');
    await assignSession(page, aId, categoryId);
    await assignSession(page, bId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    // Drag A over B's TOP half → A first, B after (same-list reorder —
    // no toast: only the sort_order write, no category change).
    const box = (await page.locator(`[data-testid="session-row-${bId}"]`).boundingBox())!;
    await dragSession(page, aId, `session-row-${bId}`, box.y + 2);

    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
    ]);
  });

  test('cross-category move: dragging a session onto a session in another category', async ({ page }) => {
    const cat1Id = await seedCategory(page, 'One');
    const cat2Id = await seedCategory(page, 'Two');
    const aId = await seedSession(page, 'chat a');
    const bId = await seedSession(page, 'chat b');
    await assignSession(page, aId, cat1Id);
    await assignSession(page, bId, cat2Id);
    await page.reload({ waitUntil: 'networkidle' });

    // TOP half of B → A becomes the first row of cat-2.
    const box = (await page.locator(`[data-testid="session-row-${bId}"]`).boundingBox())!;
    await dragSession(page, aId, `session-row-${bId}`, box.y + 2);

    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${cat1Id}`,
      `category-row-${cat2Id}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
    ]);
    expect(await sessionCategory(page, aId)).toBe(cat2Id);
    await expect(page.getByTestId('toast')).toContainText('Chat moved to category');
  });

  test('multi-select DnD: dragging a selected row moves the whole selection to the header', async ({ page }) => {
    const cat1Id = await seedCategory(page, 'One');
    const cat2Id = await seedCategory(page, 'Two');
    const topId = await seedSession(page, 'top level');
    const inCat1Id = await seedSession(page, 'in one');
    await assignSession(page, inCat1Id, cat1Id);
    await page.reload({ waitUntil: 'networkidle' });

    // Select mode + check both rows (one top-level, one in cat-1).
    await page.getByRole('button', { name: 'Select chats' }).click();
    await page.getByTestId(`session-checkbox-${topId}`).click();
    await page.getByTestId(`session-checkbox-${inCat1Id}`).click();

    // Drag ONE of the selected rows to cat-2's header → both move.
    await dragSession(page, inCat1Id, `category-row-${cat2Id}`, null);

    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${cat1Id}`,
      `category-row-${cat2Id}`,
      `session-row-${topId}`,
      `session-row-${inCat1Id}`,
    ]);
    expect(await sessionCategory(page, topId)).toBe(cat2Id);
    expect(await sessionCategory(page, inCat1Id)).toBe(cat2Id);
    // A move relocates the selection, it doesn't clear it — select mode
    // stays on and both moved sessions stay checked.
    await expect(page.getByTestId(`session-checkbox-${topId}`)).toBeChecked();
    await expect(page.getByTestId(`session-checkbox-${inCat1Id}`)).toBeChecked();
    await expect(page.getByTestId('toast')).toContainText('2 chats moved');
  });

  test('dragging an unselected row in select mode moves only that row', async ({ page }) => {
    const cat1Id = await seedCategory(page, 'One');
    const cat2Id = await seedCategory(page, 'Two');
    const aId = await seedSession(page, 'chat a');
    const bId = await seedSession(page, 'chat b');
    const cId = await seedSession(page, 'chat c');
    // Last assigned lands on top: c, b, a displays [a, b, c].
    await assignSession(page, cId, cat1Id);
    await assignSession(page, bId, cat1Id);
    await assignSession(page, aId, cat1Id);
    await page.reload({ waitUntil: 'networkidle' });

    await page.getByRole('button', { name: 'Select chats' }).click();
    await page.getByTestId(`session-checkbox-${aId}`).click();
    await page.getByTestId(`session-checkbox-${bId}`).click();

    // C is NOT selected — dragging it alone moves only C.
    await dragSession(page, cId, `category-row-${cat2Id}`, null);

    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${cat1Id}`,
      `session-row-${aId}`,
      `session-row-${bId}`,
      `category-row-${cat2Id}`,
      `session-row-${cId}`,
    ]);
    expect(await sessionCategory(page, cId)).toBe(cat2Id);
    expect(await sessionCategory(page, aId)).toBe(cat1Id);
    expect(await sessionCategory(page, bId)).toBe(cat1Id);
    // The other two stay selected.
    await expect(page.getByTestId(`session-checkbox-${aId}`)).toBeChecked();
    await expect(page.getByTestId(`session-checkbox-${bId}`)).toBeChecked();
  });

  test('rows stay draggable in select mode and while searching', async ({ page }) => {
    const aId = await seedSession(page, 'alpha');
    await page.reload({ waitUntil: 'networkidle' });
    const row = page.locator(`[data-testid="session-row-${aId}"]`);
    await expect(row).toHaveAttribute('draggable', 'true');

    await page.getByRole('button', { name: 'Select chats' }).click();
    await expect(row).toHaveAttribute('draggable', 'true');
    await page.getByRole('button', { name: 'Select chats' }).click();

    await page.locator('input[aria-label="Search chats"]').fill('alpha');
    await expect(row).toHaveAttribute('draggable', 'true');

    await page.locator('input[aria-label="Search chats"]').fill('');
    await expect(row).toHaveAttribute('draggable', 'true');
  });
});

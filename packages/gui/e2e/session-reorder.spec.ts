import { test, expect, type Page } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * Session reorder (drag & drop) — mock profile.
 *
 * Playwright has no native HTML5-drag support, so each scenario dispatches
 * dragstart/dragover/drop/dragend in-page (DataTransfer + DragEvent exist in
 * Chromium). The mock `window.electron` records every `session:reorder` id
 * list (top-first) in `__reorderCalls`; `getAllSessions` returns array order
 * (array order IS the sort_order order).
 */

const seedSession = async (page: Page, name: string): Promise<string> => {
  return page.evaluate((n: string) => {
    return (window as unknown as { electron: { createSession: (name: string, model: string) => Promise<{ id: string }> } })
      .electron.createSession(n, '')
      .then((s) => s.id);
  }, name);
};

/** Every `session:reorder` id list (top-first) the mock recorded. */
const reorderCalls = (page: Page): Promise<string[][]> =>
  page.evaluate(
    () => (window as unknown as { electron: { __reorderCalls: string[][] } }).electron.__reorderCalls,
  );

/** Seeds alpha/beta/gamma and reloads so the sidebar renders from the mock DB. */
const seedAndReload = async (page: Page) => {
  const alphaId = await seedSession(page, 'alpha');
  const betaId = await seedSession(page, 'beta');
  const gammaId = await seedSession(page, 'gamma');
  await page.reload();
  await page.waitForLoadState('networkidle');
  return { alphaId, betaId, gammaId };
};

const dragRow = async (page: Page, srcId: string, dstId: string, edge: 'top' | 'bottom') => {
  await page.evaluate(
    async ({ src, dst, edge: edgeName }) => {
      const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const source = document.querySelector(`[data-testid="session-row-${src}"]`);
      const target = document.querySelector(`[data-testid="session-row-${dst}"]`);
      if (!source || !target) throw new Error(`drag rows missing: ${src} / ${dst}`);
      const dataTransfer = new DataTransfer();
      source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
      // Let React flush the drag state before the next dispatch — consecutive
      // dispatches in one tick would hit a stale handler closure.
      await wait(50);
      const rect = target.getBoundingClientRect();
      const clientY = edgeName === 'top' ? rect.top + 2 : rect.bottom - 2;
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer, clientY }));
      await wait(50);
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer, clientY }));
      source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
    },
    { src: srcId, dst: dstId, edge },
  );
};

const domOrder = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid^="session-row-"]')).map(
      (el) => (el as HTMLElement).dataset.testid!.replace('session-row-', ''),
    ),
  );

test.describe('Session Reorder (drag & drop)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  test('drag a row to the bottom reorders the list and persists the id order', async ({ page }) => {
    const { alphaId, betaId, gammaId } = await seedAndReload(page);

    // Creation order: newest (gamma) on top.
    await expect.poll(() => domOrder(page)).toEqual([gammaId, betaId, alphaId]);

    await dragRow(page, gammaId, alphaId, 'bottom');

    await expect.poll(() => domOrder(page)).toEqual([betaId, alphaId, gammaId]);

    const calls = await reorderCalls(page);
    const lastCall = calls[calls.length - 1];
    expect(lastCall).toEqual([betaId, alphaId, gammaId]);
  });

  test('drag a row to the top inserts before the target', async ({ page }) => {
    const { alphaId, betaId, gammaId } = await seedAndReload(page);
    await expect.poll(() => domOrder(page)).toEqual([gammaId, betaId, alphaId]);

    // Move gamma to the bottom first…
    await dragRow(page, gammaId, alphaId, 'bottom');
    await expect.poll(() => domOrder(page)).toEqual([betaId, alphaId, gammaId]);

    // …then drag it (now bottom) onto beta with the top edge.
    await dragRow(page, gammaId, betaId, 'top');

    await expect.poll(() => domOrder(page)).toEqual([gammaId, betaId, alphaId]);

    const calls = await reorderCalls(page);
    const lastCall = calls[calls.length - 1];
    expect(lastCall).toEqual([gammaId, betaId, alphaId]);
  });

  test('a no-op drop sends no reorder call and leaves the order unchanged', async ({ page }) => {
    const { alphaId, betaId, gammaId } = await seedAndReload(page);
    await expect.poll(() => domOrder(page)).toEqual([gammaId, betaId, alphaId]);

    // beta already sits directly above alpha — top-edge drop is a no-op.
    await dragRow(page, betaId, alphaId, 'top');

    const calls = await reorderCalls(page);
    expect(calls).toHaveLength(0);
    await expect.poll(() => domOrder(page)).toEqual([gammaId, betaId, alphaId]);
  });

  test('a reorder survives reload', async ({ page }) => {
    const { alphaId, betaId, gammaId } = await seedAndReload(page);

    await dragRow(page, gammaId, alphaId, 'bottom');
    await expect.poll(() => domOrder(page)).toEqual([betaId, alphaId, gammaId]);

    await page.reload();
    await page.waitForLoadState('networkidle');

    await expect.poll(() => domOrder(page)).toEqual([betaId, alphaId, gammaId]);
  });

  test('a new session lands on top of a user-reordered list', async ({ page }) => {
    const { alphaId, betaId, gammaId } = await seedAndReload(page);

    await dragRow(page, gammaId, alphaId, 'bottom');
    await expect.poll(() => domOrder(page)).toEqual([betaId, alphaId, gammaId]);

    await page.getByRole('button', { name: 'New chat' }).click();
    // No confirmation toast on new-chat creation (removed as unnecessary) —
    // wait for the 4th row to land instead.
    await expect.poll(() => domOrder(page)).toHaveLength(4);

    const order = await domOrder(page);
    const seeded = new Set([alphaId, betaId, gammaId]);
    expect(order).toHaveLength(4);
    expect(seeded.has(order[0])).toBe(false);
    expect(order.slice(1)).toEqual([betaId, alphaId, gammaId]);
  });

  test('rows stay draggable while a search query is active', async ({ page }) => {
    const { alphaId } = await seedAndReload(page);

    const rows = page.locator('[data-testid^="session-row-"]');
    await expect(rows.first()).toHaveAttribute('draggable', 'true');

    await page.locator('input[aria-label="Search chats"]').fill('alpha');

    // The match stays visible AND draggable — drag & drop behaves the same
    // with or without an active search.
    const match = page.locator(`[data-testid="session-row-${alphaId}"]`);
    await expect(match).toBeVisible();
    await expect(match).toHaveAttribute('draggable', 'true');
  });

  test('select mode keeps rows draggable (multi-select DnD)', async ({ page }) => {
    await seedAndReload(page);

    const rows = page.locator('[data-testid^="session-row-"]');
    await expect(rows.first()).toHaveAttribute('draggable', 'true');

    await page.getByRole('button', { name: 'Select chats' }).click();
    await expect(rows.first()).toHaveAttribute('draggable', 'true');

    await page.getByRole('button', { name: 'Select chats' }).click();
    await expect(rows.first()).toHaveAttribute('draggable', 'true');
  });
});

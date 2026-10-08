import { test, expect } from './helpers/test';
import type { Page } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * Session categories — mock profile.
 *
 * Data is seeded through the mock `window.electron` (page.evaluate) and
 * user flows run through the real UI. Category-header DnD uses the same
 * in-page DragEvent/DataTransfer dispatch pattern as session-reorder.spec.ts,
 * targeting `category-row-<id>`.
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

const setCategoryCollapsed = async (page: Page, categoryId: string, collapsed: boolean): Promise<void> =>
  page.evaluate(
    ([cid, coll]) => {
      const electron = (window as unknown as {
        electron: { setCategoryCollapsed: (cid: string, collapsed: boolean) => Promise<unknown> };
      }).electron;
      return electron.setCategoryCollapsed(cid, coll as boolean) as Promise<void>;
    },
    [categoryId, collapsed] as [string, boolean],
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

const dragCategory = async (page: Page, srcId: string, dstId: string, edge: 'top' | 'bottom') => {
  const dragHandle = await page.evaluateHandle(
    async ({ src, dst, edge: edgeName }) => {
      const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const source = document.querySelector(`[data-testid="category-row-${src}"]`);
      const target = document.querySelector(`[data-testid="category-row-${dst}"]`);
      if (!source || !target) throw new Error(`category rows missing: ${src} / ${dst}`);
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
  // evaluateHandle pins the drag Promise as a DevTools remote object — a bare
  // page.evaluate leaves it unowned, so V8 GC can collect it mid-flight under
  // load (CDP 'Promise was collected', misreported as 'context was destroyed').
  await dragHandle.evaluate((p) => p);
  await dragHandle.dispose();
};

/** Creates a category through the UI (Add category → dialog → Save). */
const addCategoryViaUi = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Add category' }).click();
  await page.getByRole('dialog').getByLabel('Category name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(name, { exact: true })).not.toHaveCount(0);
};

/** Moves a chat into a category through the UI (row menu → submenu). */
const moveToCategoryViaUi = async (page: Page, sessionName: string, categoryLabel: string) => {
  await page.getByRole('button', { name: `Menu for ${sessionName}`, exact: true }).click();
  await page.getByText('Move to category').click();
  await page.getByRole('menuitem', { name: categoryLabel }).click();
};

/** Opens a category header menu (by testid — duplicate names stay unambiguous). */
const openCategoryMenu = async (page: Page, categoryId: string) => {
  await page.getByTestId(`category-menu-${categoryId}`).click();
};

test.describe('Session Categories', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 1000));
  });

  test('S1 — adding a category renders a bold header; an empty category stays visible with no rows', async ({ page }) => {
    await addCategoryViaUi(page, 'Work');

    const header = page.getByText('Work', { exact: true });
    await expect(header).toBeVisible();
    await expect(header).toHaveCSS('font-weight', '700');

    // The empty state is replaced by the live category block.
    await expect(page.getByText('No chats yet')).toHaveCount(0);
    await expect(page.locator('[data-testid^="session-row-"]')).toHaveCount(0);
  });

  test('S2 — two categories with the same name both appear as distinct entities', async ({ page }) => {
    await addCategoryViaUi(page, 'Work');
    await expect(page.getByText('Work', { exact: true })).toHaveCount(1);

    await addCategoryViaUi(page, 'Work');
    await expect(page.getByText('Work', { exact: true })).toHaveCount(2);
  });

  test('S1/S5 — moving a chat to a category relocates the row under the header', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await page.reload({ waitUntil: 'networkidle' });

    await moveToCategoryViaUi(page, 'Chat A', 'Work');

    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`, `session-row-${sessionId}`]);
    expect(await sessionCategory(page, sessionId)).toBe(categoryId);
    // In-category rows sit indented under the header (pl: 8 at the 4px unit
    // = 32px; header and top-level rows share the 16px gutter).
    await expect(page.locator(`[data-testid="session-row-${sessionId}"]`)).toHaveCSS('padding-left', '32px');
  });

  test('S1/S5 — sessions append at the end of the category in assignment order (insertion order)', async ({ page }) => {
    const olderId = await seedSession(page, 'older chat');
    const newerId = await seedSession(page, 'newer chat');
    const categoryId = await seedCategory(page, 'Work');
    // Assign the OLDER session first — in-list order is the INSERTION order
    // (v12 end-append), not recency.
    await assignSession(page, olderId, categoryId);
    await assignSession(page, newerId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    // The first-assigned session stays first.
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${categoryId}`,
      `session-row-${olderId}`,
      `session-row-${newerId}`,
    ]);
  });

  test('S6 — "No category" returns the chat to the top level', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await assignSession(page, sessionId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`, `session-row-${sessionId}`]);

    await moveToCategoryViaUi(page, 'Chat A', 'No category');

    await expect.poll(() => listOrder(page)).toEqual([`session-row-${sessionId}`, `category-row-${categoryId}`]);
    expect(await sessionCategory(page, sessionId)).toBe(null);
  });

  test('S3 — renaming a category updates the header and keeps its sessions', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await assignSession(page, sessionId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await openCategoryMenu(page, categoryId);
    await page.getByText('Edit').click();
    await expect(page.getByText('Edit Category')).toBeVisible();
    const field = page.getByRole('dialog').getByLabel('Category name');
    await expect(field).toHaveValue('Work');
    await field.fill('Ops');
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Ops', { exact: true })).toBeVisible();
    await expect(page.getByText('Work', { exact: true })).toHaveCount(0);
    await expect.poll(() => listOrder(page)).toEqual([`category-row-${categoryId}`, `session-row-${sessionId}`]);
  });

  test('S7 — deleting an empty category confirms with a single Delete button', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    await page.reload({ waitUntil: 'networkidle' });

    await openCategoryMenu(page, categoryId);
    await page.getByText('Delete').click();
    await expect(page.getByText('Are you sure you want to delete category "Work"?')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete category only' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect(page.getByTestId(`category-row-${categoryId}`)).toHaveCount(0);
    const cats = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { _categories: Array<{ id: string }> };
      }).electron;
      return electron._categories.map((c) => c.id);
    });
    expect(cats).toEqual([]);
  });

  test('S7a — "Delete category and chats" removes the category and its session rows', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await assignSession(page, sessionId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await openCategoryMenu(page, categoryId);
    await page.getByText('Delete').click();
    await expect(page.getByText('Category "Work" has 1 chat.')).toBeVisible();
    await page.getByRole('button', { name: 'Delete category and chats' }).click();

    await expect(page.getByTestId(`category-row-${categoryId}`)).toHaveCount(0);
    await expect(page.locator(`[data-testid="session-row-${sessionId}"]`)).toHaveCount(0);
    const sessions = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { _sessions: Array<{ id: string }> };
      }).electron;
      return electron._sessions.map((s) => s.id);
    });
    expect(sessions).toEqual([]);
  });

  test('S7b — "Delete category only" keeps the chats and returns them to the top level', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await assignSession(page, sessionId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await openCategoryMenu(page, categoryId);
    await page.getByText('Delete').click();
    await page.getByRole('button', { name: 'Delete category only' }).click();

    await expect(page.getByTestId(`category-row-${categoryId}`)).toHaveCount(0);
    await expect.poll(() => listOrder(page)).toEqual([`session-row-${sessionId}`]);
    expect(await sessionCategory(page, sessionId)).toBe(null);
  });

  test('S7c — cancelling the delete dialog leaves the category and its chats unchanged', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const categoryId = await seedCategory(page, 'Work');
    await assignSession(page, sessionId, categoryId);
    await page.reload({ waitUntil: 'networkidle' });

    await openCategoryMenu(page, categoryId);
    await page.getByText('Delete').click();
    await page.getByRole('button', { name: 'Cancel' }).click();

    await expect(page.getByTestId(`category-row-${categoryId}`)).toBeVisible();
    await expect(page.locator(`[data-testid="session-row-${sessionId}"]`)).toBeVisible();
    expect(await sessionCategory(page, sessionId)).toBe(categoryId);
  });

  test('S4 — dragging a category header reorders the blocks; sessions follow their header', async ({ page }) => {
    const workId = await seedCategory(page, 'Work');
    const homeId = await seedCategory(page, 'Home');
    const gymId = await seedCategory(page, 'Gym');
    const workChat = await seedSession(page, 'work chat');
    const homeChat = await seedSession(page, 'home chat');
    const gymChat = await seedSession(page, 'gym chat');
    await assignSession(page, workChat, workId);
    await assignSession(page, homeChat, homeId);
    await assignSession(page, gymChat, gymId);
    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${workId}`, `session-row-${workChat}`,
      `category-row-${homeId}`, `session-row-${homeChat}`,
      `category-row-${gymId}`, `session-row-${gymChat}`,
    ]);

    // Top edge of Gym → Work moves between Home and Gym.
    await dragCategory(page, workId, gymId, 'top');
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${homeId}`, `session-row-${homeChat}`,
      `category-row-${workId}`, `session-row-${workChat}`,
      `category-row-${gymId}`, `session-row-${gymChat}`,
    ]);
    let calls = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { __categoryReorderCalls: string[][] };
      }).electron;
      return electron.__categoryReorderCalls;
    });
    expect(calls[calls.length - 1]).toEqual([homeId, workId, gymId]);

    // Bottom edge of Gym → Work moves to the very bottom.
    await dragCategory(page, workId, gymId, 'bottom');
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${homeId}`, `session-row-${homeChat}`,
      `category-row-${gymId}`, `session-row-${gymChat}`,
      `category-row-${workId}`, `session-row-${workChat}`,
    ]);
    calls = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { __categoryReorderCalls: string[][] };
      }).electron;
      return electron.__categoryReorderCalls;
    });
    expect(calls[calls.length - 1]).toEqual([homeId, gymId, workId]);
  });

  test('S1/S4 — categories, assignments and order survive a reload', async ({ page }) => {
    const sessionId = await seedSession(page, 'Chat A');
    const firstId = await seedCategory(page, 'Work');
    const secondId = await seedCategory(page, 'Home');
    await assignSession(page, sessionId, firstId);
    await page.reload({ waitUntil: 'networkidle' });

    // Reorder through the UI: Work → bottom edge of Home.
    await dragCategory(page, firstId, secondId, 'bottom');
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${secondId}`,
      `category-row-${firstId}`, `session-row-${sessionId}`,
    ]);

    await page.reload({ waitUntil: 'networkidle' });
    await expect.poll(() => listOrder(page)).toEqual([
      `category-row-${secondId}`,
      `category-row-${firstId}`, `session-row-${sessionId}`,
    ]);
    expect(await sessionCategory(page, sessionId)).toBe(firstId);
  });

  test('S4 — category headers stay draggable while searching and in select mode', async ({ page }) => {
    const categoryId = await seedCategory(page, 'Work');
    await page.reload({ waitUntil: 'networkidle' });
    const header = page.getByTestId(`category-row-${categoryId}`);
    await expect(header).toHaveAttribute('draggable', 'true');

    // Search no longer disables dragging — a header stays draggable whether
    // or not it currently holds a match.
    await page.locator('input[aria-label="Search chats"]').fill('zzz-no-match');
    await expect(header).toBeVisible();
    await expect(header).toHaveAttribute('draggable', 'true');
    await page.locator('input[aria-label="Search chats"]').fill('');
    await expect(header).toHaveAttribute('draggable', 'true');

    // Select mode no longer disables drag (multi-select DnD) — the header
    // stays draggable while in select mode and after exiting.
    await page.getByRole('button', { name: 'Select chats' }).click();
    await expect(header).toHaveAttribute('draggable', 'true');
    await page.getByRole('button', { name: 'Select chats' }).click();
    await expect(header).toHaveAttribute('draggable', 'true');
  });

  test('S5 — search auto-expands a matching collapsed category; select-all + drag bulk-moves the search results to another category', async ({ page }) => {
    const workId = await seedCategory(page, 'Work');
    const homeId = await seedCategory(page, 'Home');
    const quantumOneId = await seedSession(page, 'Quantum One');
    await seedSession(page, 'Other chat');
    const quantumTwoId = await seedSession(page, 'Quantum Two');
    await assignSession(page, quantumTwoId, workId);
    await setCategoryCollapsed(page, workId, true);
    await page.reload({ waitUntil: 'networkidle' });

    // Work starts collapsed — its session is hidden.
    await expect(page.getByRole('button', { name: 'Expand category Work' })).toBeVisible();
    await expect(page.getByTestId(`session-row-${quantumTwoId}`)).toHaveCount(0);

    // Searching a term matching a session inside Work auto-expands it
    // (visually) without touching the persisted flag.
    await page.locator('input[aria-label="Search chats"]').fill('quantum');
    await expect(page.getByRole('button', { name: 'Collapse category Work' })).toBeVisible();
    await expect(page.getByTestId(`session-row-${quantumTwoId}`)).toBeVisible();
    await expect(page.getByText('Other chat')).toHaveCount(0);

    // Select mode + "select all" picks up every currently visible
    // (search-matching) session, including the one inside the auto-expanded
    // category.
    await page.getByRole('button', { name: 'Select chats' }).click();
    await page.getByTestId('select-all-checkbox').click();
    await expect(page.getByTestId(`session-checkbox-${quantumOneId}`)).toBeChecked();
    await expect(page.getByTestId(`session-checkbox-${quantumTwoId}`)).toBeChecked();

    // Dragging one of the selected (search-matching) rows onto another
    // category header bulk-moves the WHOLE selection there.
    await page.evaluate(
      async ({ src, dst }) => {
        const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
        const source = document.querySelector(`[data-testid="session-row-${src}"]`);
        const target = document.querySelector(`[data-testid="category-row-${dst}"]`);
        if (!source || !target) throw new Error(`row missing: ${src} / ${dst}`);
        const dataTransfer = new DataTransfer();
        source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
        await wait(50);
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
        await wait(50);
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
        source.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer }));
      },
      { src: quantumOneId, dst: homeId },
    );

    await expect(page.getByText('2 chats moved')).toBeVisible();
    expect(await sessionCategory(page, quantumOneId)).toBe(homeId);
    expect(await sessionCategory(page, quantumTwoId)).toBe(homeId);
    // A move relocates the selection, it doesn't clear it — select mode
    // stays on and both moved sessions stay checked.
    await expect(page.getByRole('button', { name: 'Delete selected chats' })).toBeVisible();
    await expect(page.getByTestId(`session-checkbox-${quantumOneId}`)).toBeChecked();
    await expect(page.getByTestId(`session-checkbox-${quantumTwoId}`)).toBeChecked();
  });
});

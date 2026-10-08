import { test as base, type Page } from '@playwright/test';

/**
 * Store handles for the specs that drive the app through its zustand stores
 * (switch session, send a message, raise a toast) instead of the UI.
 *
 * The app does NOT expose them — test plumbing has no place in `main.tsx`.
 * E2E always runs against the Vite dev server (`webServer` in
 * `playwright.config.ts`), which serves every source module at `/src/...`,
 * so the page can import the very module instances the app itself uses and
 * hang them on `window` for the spec's `page.evaluate` calls.
 *
 * Written as a source string (not a function): Playwright compiles specs to
 * CommonJS, which would rewrite a literal `import()` inside an evaluated
 * function into a `require` that does not exist in the browser.
 */
const INSTALL_STORE_HANDLES = `(async () => {
  if (window._lrdChatStore) return;
  const [session, chat, ui] = await Promise.all([
    import('/src/stores/sessionStore.ts'),
    import('/src/stores/chatStore.ts'),
    import('/src/stores/uiStore.ts'),
  ]);
  window._lrdChatSessionStore = session.useSessionStore;
  window._lrdChatStore = chat.useChatStore;
  window._lrdChatUiStore = ui.useUiStore;
})()`;

export const installStoreHandles = (page: Page): Promise<unknown> => page.evaluate(INSTALL_STORE_HANDLES);

/**
 * `test` with the store handles installed after every navigation
 * (`goto` / `reload`) — a reload drops the window globals along with the page.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const goto = page.goto.bind(page);
    const reload = page.reload.bind(page);
    page.goto = async (...args: Parameters<Page['goto']>) => {
      const response = await goto(...args);
      await installStoreHandles(page);
      return response;
    };
    page.reload = async (...args: Parameters<Page['reload']>) => {
      const response = await reload(...args);
      await installStoreHandles(page);
      return response;
    };
    await use(page);
  },
});

export { expect } from '@playwright/test';

import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * E2E spec — GUI endpoint settings visibility + model-selection gating.
 *
 * Verifies (via an injected window.electron mock):
 *  1. Reachability: gear icon → Dialog → SettingsPanel visible.
 *  2. Save + re-check: save valid endpoint → snackbar.
 *  3. Gating — not connected: getAvailableModels rejects → hint + buttons.
 *  4. Gating — Open Settings shortcut: hint button opens Dialog.
 *  5. Gating — connected: getAvailableModels resolves → selector enabled.
 *  6. Gating — Retry: from not-connected, click Retry (mock resolves) → connected.
 *  7. Test connection (pre-save probe): failing mock → error; passing → success.
 */

test.describe('Settings visibility + model-selection gating', () => {
  /**
   * Helper: set up a fresh page with the mock electron script and optional
   * flags. The init script runs before page load, so flags are in effect
   * for the initial checkBackendConnection on mount.
   */
  async function setupPage(
    page: import('@playwright/test').Page,
    opts?: { modelsReject?: boolean; testConnectionOk?: boolean },
  ) {
    const flagSnippet = `
      window.electron.__modelsReject = ${opts?.modelsReject ?? false};
      window.electron.__testConnectionOk = ${opts?.testConnectionOk ?? true};
    `;
    await page.addInitScript(MOCK_ELECTRON_SCRIPT + flagSnippet);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
  }

  // ── 1. Reachability ───────────────────────────────────────────────────────

  test('gear icon visible → click → Dialog opens showing SettingsPanel', async ({ page }) => {
    await setupPage(page);

    // Gear icon (Settings) should be visible in the AppBar
    const settingsIcon = page.getByRole('button', { name: 'Settings' });
    await expect(settingsIcon).toBeVisible({ timeout: 5000 });

    // Click it → Dialog opens
    await settingsIcon.click();

    // SettingsPanel content becomes visible inside the Dialog
    const apiEndpointField = page.getByLabel('API endpoint');
    await expect(apiEndpointField).toBeVisible({ timeout: 5000 });

    // Not getByLabel('API key') — it substring-matches the MCP export
    // tooltip's "...includes API keys..." too (strict-mode violation).
    const apiKeyField = page.getByRole('textbox', { name: 'API Key' });
    await expect(apiKeyField).toBeVisible({ timeout: 5000 });

    const testConnectionBtn = page.getByRole('button', { name: 'Test connection' });
    await expect(testConnectionBtn).toBeVisible({ timeout: 5000 });
  });

  // ── 2. Blur autosave ──────────────────────────────────────────────────────

  test('blur valid endpoint autosaves without error (Save button gone)', async ({ page }) => {
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // The Save button must be gone entirely.
    await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);

    // Blur the endpoint field → autosave.
    await page.getByLabel('API endpoint').blur();

    // Field still shows a valid URL, no red error border, no "Settings saved" snackbar.
    await expect(page.getByLabel('API endpoint')).toHaveValue(/http/);
    await expect(page.getByLabel('API endpoint')).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByText('Settings saved')).toHaveCount(0);
  });

  test('invalid endpoint on blur shows red border, no save', async ({ page }) => {
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Set an invalid endpoint and blur.
    await page.getByLabel('API endpoint').fill('not-a-url');
    await page.getByLabel('API endpoint').blur();

    // Red border (MUI sets aria-invalid=true on the input when error is true).
    await expect(page.getByLabel('API endpoint')).toHaveAttribute('aria-invalid', 'true');
    // No success snackbar.
    await expect(page.getByText('Settings saved')).toHaveCount(0);
  });

  // ── 3. Gating — not connected ─────────────────────────────────────────────

  test('not connected: getAvailableModels rejects → hint + Open Settings + Retry visible, selector disabled', async ({ page }) => {
    // Mock rejects from the start → initial check on mount fails
    await setupPage(page, { modelsReject: true });

    // The not-connected hint should be visible
    const hint = page.getByText('Not connected to the AI backend');
    await expect(hint).toBeVisible({ timeout: 10000 });

    // Open Settings button
    await expect(page.getByText('Open Settings')).toBeVisible();

    // Retry button
    await expect(page.getByText('Retry')).toBeVisible();

    // The model selector (combobox) should be disabled
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeDisabled();
  });

  // ── 4. Gating — Open Settings shortcut ────────────────────────────────────

  test('not connected → click Open Settings → Dialog opens', async ({ page }) => {
    // Mock rejects from the start
    await setupPage(page, { modelsReject: true });

    // Wait for the not-connected state
    await expect(page.getByText('Not connected to the AI backend')).toBeVisible({ timeout: 10000 });

    // Click "Open Settings" from the hint
    await page.getByText('Open Settings').click();

    // Dialog opens with the settings panel
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });
  });

  // ── 5. Gating — connected ─────────────────────────────────────────────────

  test('connected: getAvailableModels resolves → selector enabled + populated', async ({ page }) => {
    // Default mock resolves — the initial check on mount should connect
    await setupPage(page);

    // The combobox should be enabled (connected)
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 10000 });

    // The not-connected hint should NOT be visible
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);
  });

  // ── 6. Gating — Retry ─────────────────────────────────────────────────────

  test('not connected → click Retry (mock now resolves) → selector transitions to connected', async ({ page }) => {
    // Start with reject → initial check fails
    await setupPage(page, { modelsReject: true });

    // Wait for not-connected state
    await expect(page.getByText('Not connected to the AI backend')).toBeVisible({ timeout: 10000 });

    // Now switch the mock to resolve (the flag is mutable at runtime)
    await page.evaluate(() => {
      (window as any).electron.__modelsReject = false;
    });

    // Click Retry
    await page.getByText('Retry').click();

    // The combobox should become enabled (connected)
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 10000 });

    // Hint should disappear
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);
  });

  // ── 7. Test connection (pre-save probe) ───────────────────────────────────

  test('test connection with failing mock → error shown', async ({ page }) => {
    // Mock testConnection fails from the start
    await setupPage(page, { testConnectionOk: false });

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Click Test connection
    await page.getByRole('button', { name: 'Test connection' }).click();

    // An error alert or snackbar should appear (both the inline Alert and
    // the Snackbar show the same message — use .first() to avoid strict-mode
    // violation on the duplicate text).
    await expect(
      page.getByText(/AI endpoint is not reachable/i).first()
    ).toBeVisible({ timeout: 5000 });
  });

  test('test connection with passing mock → success shown', async ({ page }) => {
    // Default mock passes
    await setupPage(page);

    // Open settings
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('API endpoint')).toBeVisible({ timeout: 5000 });

    // Default mock passes — click Test connection
    await page.getByRole('button', { name: 'Test connection' }).click();

    // Success snackbar
    await expect(
      page.getByText(/Connected/i)
    ).toBeVisible({ timeout: 5000 });
  });
});

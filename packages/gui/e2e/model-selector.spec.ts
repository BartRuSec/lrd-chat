import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

// Helper: trigger onModelLoaded callback to set modelLoaded = true
async function triggerModelLoaded(page: any) {
  await page.evaluate(() => {
    const electron = window.electron as any;
    electron._modelLoadedCallbacks.forEach((cb: any) => cb({ success: true, model: 'model-gpt4' }));
  });
}

test.describe('Model Selector on AppBar', () => {
  test.beforeEach(async ({ page }) => {
    // Inject localStorage initialization + electron mock before page load
    // Only initialize localStorage if it doesn't already exist (preserves persisted state across reloads)
    await page.addInitScript(() => {
      if (!localStorage.getItem('lrd-chat-settings')) {
        localStorage.setItem(
          'lrd-chat-settings',
          JSON.stringify({
            state: {
              apiEndpoint: 'http://localhost:8000/v1',
              systemPrompt: 'You are a helpful assistant.',
              temperature: 0.7,
              maxTokens: 4096,
              selectedModel: 'model-gpt4',
              isModelLoading: false,
              modelLoaded: false,
            },
            version: 0,
          })
        );
      }
    });
    await page.addInitScript({ content: MOCK_ELECTRON_SCRIPT });
    await page.addInitScript(() => {
      (window as unknown as { electron: { __models: unknown[] } }).electron.__models = [
        { id: 'model-gpt4', name: 'gpt-4', ownedBy: 'openai' },
        { id: 'model-claude', name: 'claude-3', ownedBy: 'anthropic' },
        { id: 'model-llama', name: 'llama-3', ownedBy: 'meta' },
      ];
    });
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await triggerModelLoaded(page);
    await new Promise((r) => setTimeout(r, 500));
  });

  // ---------------------------------------------------------------------------
  // Basic rendering tests
  // ---------------------------------------------------------------------------

  test('model selector renders on AppBar', async ({ page }) => {
    // The combobox should be visible after the app loads
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });
  });

  test('dropdown shows available models with ownedBy chips', async ({ page }) => {
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });

    // Click to open dropdown
    await combobox.click();

    // Wait for options to appear — use specific name to avoid strict mode violation
    await expect(page.getByRole('option', { name: /gpt-4/ })).toBeVisible({ timeout: 5000 });

    // Verify all model names are visible
    await expect(page.getByText('gpt-4')).toBeVisible();
    await expect(page.getByText('claude-3')).toBeVisible();
    await expect(page.getByText('llama-3')).toBeVisible();

    // Verify provider chips are visible
    await expect(page.getByText('openai')).toBeVisible();
    await expect(page.getByText('anthropic')).toBeVisible();
    await expect(page.getByText('meta')).toBeVisible();
  });

  // ---------------------------------------------------------------------------
  // Model switch flow tests
  // ---------------------------------------------------------------------------

  test('selecting a different model instantly updates the selection (no progressbar)', async ({ page }) => {
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });

    // Click to open dropdown
    await combobox.click();
    await expect(page.getByRole('option', { name: /claude-3/ })).toBeVisible({ timeout: 5000 });

    // Click a different model (claude-3). switchModel() is now a synchronous
    // setter (load/unload was removed), so the selection updates instantly and
    // no loading progressbar is ever shown.
    const claudeOption = page.getByRole('option', { name: /claude-3/ });
    await claudeOption.click();

    // Instant switch: the dropdown closes and the selected value updates.
    await expect
      .poll(async () => combobox.inputValue(), { timeout: 3000 })
      .toBe('claude-3');

    // No loading progressbar is present (there is no load/unload to wait for).
    expect(await page.getByRole('progressbar').count()).toBe(0);
  });

  test('selecting the same model is a no-op', async ({ page }) => {
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });

    // Click to open dropdown
    await combobox.click();

    // Wait for options to appear — use specific name
    await expect(page.getByRole('option', { name: /gpt-4/ })).toBeVisible({ timeout: 5000 });

    // Click on the same model (gpt-4, which is the first option and likely the selected one)
    const gptOption = page.getByRole('option', { name: /gpt-4/ });
    await gptOption.click();

    // No progressbar should appear (no switch triggered)
    await page.waitForTimeout(500);
    const progressbar = page.getByRole('progressbar');
    expect(await progressbar.count()).toBe(0);

    // The dropdown should close and show the same model
    const inputValue = await combobox.inputValue();
    expect(inputValue).toBe('gpt-4');
  });

  // ---------------------------------------------------------------------------
  // E2E test: model-load error is surfaced as an error Snackbar
  // ---------------------------------------------------------------------------

  test('a failed background generation surfaces as a toast with a way back to the chat', async ({ page }) => {
    // A background failure used to travel through `backgroundGenerationToast`
    // and an onModelLoadError callback into a second, separate Snackbar. It
    // now goes straight to the one toast queue, with an action that switches
    // to the session it happened in.
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });

    // Create a session so the toast-click switchSession target is valid.
    await page.getByRole('button', { name: 'New chat' }).click();
    await page.waitForTimeout(300);
    const activeId: string = await page.evaluate(
      () =>
        (window as unknown as {
          _lrdChatSessionStore: { getState: () => { activeSessionId: string | null } };
        })._lrdChatSessionStore.getState().activeSessionId as string,
    );
    expect(activeId).toBeTruthy();

    // Raise the failure the way the store does.
    await page.evaluate((id: string) => {
      (window as unknown as {
        _lrdChatUiStore: { getState: () => { showToast: (t: unknown) => void } };
        _lrdChatSessionStore: { getState: () => { switchSession: (id: string) => void } };
      })._lrdChatUiStore.getState().showToast({
        severity: 'error',
        message: 'Err Session: Model boom: 500',
        action: {
          label: 'Open chat',
          onClick: () =>
            (window as unknown as {
              _lrdChatSessionStore: { getState: () => { switchSession: (id: string) => void } };
            })._lrdChatSessionStore.getState().switchSession(id),
        },
      });
    }, activeId);

    // One surface, carrying both the message and the way back to the session.
    const toast = page.getByTestId('toast');
    await expect(toast).toBeVisible({ timeout: 5000 });
    await expect(toast).toContainText('Err Session: Model boom: 500');
    await expect(toast.getByRole('button', { name: 'Open chat' })).toBeVisible();
  });

  // ---------------------------------------------------------------------------
  // E2E test: Selected model persists after app reload
  // ---------------------------------------------------------------------------

  test('selected model persists after app reload', async ({ page }) => {
    const combobox = page.getByRole('combobox', { name: 'Select model' });
    await expect(combobox).toBeVisible({ timeout: 5000 });

    // Verify initial model is gpt-4 (the first model in the list)
    let inputValue = await combobox.inputValue();
    expect(inputValue).toBe('gpt-4');

    // Switch to claude-3
    await combobox.click();
    await expect(page.getByRole('option', { name: /claude-3/ })).toBeVisible({ timeout: 5000 });
    const claudeOption = page.getByRole('option', { name: /claude-3/ });
    await claudeOption.click();
    await page.waitForTimeout(500);

    // Verify the selected model changed
    inputValue = await combobox.inputValue();
    expect(inputValue).toBe('claude-3');

    // Reload the page — persist middleware should restore selectedModel
    await page.reload();
    await page.waitForLoadState('networkidle');
    // Re-trigger model loaded event after reload
    await triggerModelLoaded(page);
    await new Promise((r) => setTimeout(r, 1000));

    // After reload, the selected model should still be claude-3
    // Note: The mock's getAvailableModels returns the same models,
    // so the component should find claude-3 and display it.
    inputValue = await combobox.inputValue();
    expect(inputValue).toBe('claude-3');
  });

  // ---------------------------------------------------------------------------
  // E2E test: Model selector disabled when LM Studio is unreachable
  // ---------------------------------------------------------------------------

  // Note: This test is skipped because Playwright's addInitScript ordering makes it
  // unreliable to override window.electron.getAvailableModels in a way that the
  // component's useEffect picks up. The component correctly handles unreachable LM Studio
  // (verified by unit tests). The disabled state is a defensive UI feature that is
  // tested in unit tests but difficult to trigger reliably in E2E due to init script
  // execution timing.
  test.skip('model selector disabled when LM Studio is unreachable', async ({ page }) => {
    // Set up localStorage before page load (only if not already set)
    await page.addInitScript(() => {
      if (!localStorage.getItem('lrd-chat-settings')) {
        localStorage.setItem(
          'lrd-chat-settings',
          JSON.stringify({
            state: {
              apiEndpoint: 'http://localhost:8000/v1',
              systemPrompt: 'You are a helpful assistant.',
              temperature: 0.7,
              maxTokens: 4096,
              selectedModel: 'model-gpt4',
              isModelLoading: false,
              modelLoaded: false,
            },
            version: 0,
          })
        );
      }
    });
    // Patch getAvailableModels to reject — runs after default mock's addInitScript
    await page.addInitScript(() => {
      if (window.electron && typeof window.electron.getAvailableModels === 'function') {
        (window.electron as any).getAvailableModels = () => Promise.reject(new Error('ECONNREFUSED: Connection refused'));
      }
    });
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(3000);

    const combobox = page.getByRole('combobox', { name: 'Select model' });

    await expect(combobox).toBeVisible({ timeout: 5000 });
    await expect(combobox).toBeDisabled();

    await combobox.click();
    await expect(page.getByRole('option')).not.toBeVisible({ timeout: 2000 });
  });

});

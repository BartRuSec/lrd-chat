import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * E2E spec — attachments reaching the model.
 *
 * The bug this feature fixes was invisible in the UI: a chip rendered, the
 * file was persisted, and the request went out without it. So every
 * assertion here reads the recorded outgoing `messages`, not the screen.
 */

const SYSTEM_PROMPT = 'You are a helpful assistant. Respond in the same language as the user.';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Part = { type: string; text?: string };

const outgoingParts = async (page: import('@playwright/test').Page): Promise<Part[]> => {
  // The send is async (persist → files:prepare → compose), so wait for the
  // request rather than racing it.
  await expect
    .poll(async () => page.evaluate(() => (window as any).electron.__streamCalls.length), {
      timeout: 5000,
    })
    .toBeGreaterThan(0);
  const call = await page.evaluate(() => (window as any).electron.__streamCalls[0]);
  expect(call, 'no stream call was recorded').toBeDefined();
  const messages = call.messages as Array<{ role: string; content: unknown }>;
  const last = messages[messages.length - 1];
  expect(Array.isArray(last.content), 'attachment message should be content parts').toBe(true);
  return last.content as Part[];
};

const attachPdf = async (page: import('@playwright/test').Page, name = 'doc.pdf'): Promise<void> => {
  await page.setInputFiles('input[type="file"]', {
    name,
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 fake'),
  });
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript((sysPrompt) => {
    localStorage.setItem(
      'lrd-chat-settings',
      JSON.stringify({
        state: {
          apiEndpoint: 'http://localhost:8000/v1',
          systemPrompt: sysPrompt,
          temperature: 0.7,
          maxTokens: 4096,
          selectedModel: 'e2e-model',
          autoPreprocess: true,
          exposeAttachmentPaths: true,
        },
        version: 0,
      }),
    );
  }, SYSTEM_PROMPT);
  await page.addInitScript(MOCK_ELECTRON_SCRIPT);
});

test.describe('Attachments', () => {
  test('a binary attachment is announced to the model, not silently dropped', async ({ page }) => {
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page);
    await input.fill('Co znajduje się w tym załączniku?');
    await input.press('Enter');

    const parts = await outgoingParts(page);
    const text = parts.map((p) => p.text ?? '').join('\n');
    // The old behaviour sent only the question; the model answered
    // "I received no attachment" — truthfully.
    expect(text).toContain('doc.pdf');
    expect(text).toContain('application/pdf');
  });

  test('an attachment can be sent with no typed message', async ({ page }) => {
    await page.goto('/');
    await page.getByPlaceholder(/type a message/i).waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page, 'only.pdf');
    await page.locator('[data-testid="SendIcon"]').locator('..').click();

    const parts = await outgoingParts(page);
    expect(parts.map((p) => p.text ?? '').join('\n')).toContain('only.pdf');
  });

  test('extracted text replaces the placeholder and no path is offered', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron.__preparedFixture = {
        '*': { extractedText: 'TREŚĆ UMOWY NAJMU', extractedBy: 'tika__Extract_Text_from_Document' },
      };
    });
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page);
    await input.fill('Podsumuj');
    await input.press('Enter');

    const text = (await outgoingParts(page)).map((p) => p.text ?? '').join('\n');
    expect(text).toContain('TREŚĆ UMOWY NAJMU');
    // The re-entrancy guard: with the text in hand the model must not be
    // handed a path that invites it to call the tool again every round.
    expect(text).not.toContain('On disk at:');
  });

  test('the on-disk path reaches the model when nothing could read the file', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron.__preparedFixture = { '*': { localPath: '/Users/b/Downloads/doc.pdf' } };
    });
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page);
    await input.fill('Co to jest?');
    await input.press('Enter');

    const text = (await outgoingParts(page)).map((p) => p.text ?? '').join('\n');
    expect(text).toContain('On disk at: /Users/b/Downloads/doc.pdf');
    // Facts only — the app never tells the model what to do with the file.
    expect(text).not.toMatch(/if you have a tool|call it with|you should/i);
  });

  test('an extraction failure is reported and the message is still sent', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron.__preparedFixture = {
        '*': { error: 'Tika server disconnected', localPath: '/tmp/doc.pdf' },
      };
    });
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page);
    await input.fill('Podsumuj');
    await input.press('Enter');

    const text = (await outgoingParts(page)).map((p) => p.text ?? '').join('\n');
    expect(text).toContain('Tika server disconnected');
    expect(text).toContain('doc.pdf');
  });

  test('preparation is requested once, with the session ids and the picker path', async ({ page }) => {
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await attachPdf(page);
    await input.fill('Podsumuj');
    await input.press('Enter');

    await expect
      .poll(async () => page.evaluate(() => (window as any).electron.__prepareCalls.length))
      .toBe(1);
    const req = await page.evaluate(() => (window as any).electron.__prepareCalls[0]);
    expect(req.ids).toHaveLength(1);
    expect(req.autoPreprocess).toBe(true);
    expect(req.exposeLocalPaths).toBe(true);
    expect(Object.values(req.sourcePaths)).toContain('/fixtures/doc.pdf');
  });

  test('a text file still goes inline, with its path stated plainly', async ({ page }) => {
    await page.addInitScript(() => {
      (window as any).electron.__preparedFixture = { '*': { localPath: '/fixtures/app.js' } };
    });
    await page.goto('/');
    const input = page.getByPlaceholder(/type a message/i);
    await input.waitFor({ state: 'visible', timeout: 5000 });

    await page.setInputFiles('input[type="file"]', {
      name: 'app.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from('console.log("hi")'),
    });
    await input.fill('Co robi ten kod?');
    await input.press('Enter');

    const text = (await outgoingParts(page)).map((p) => p.text ?? '').join('\n');
    expect(text).toContain('console.log("hi")');
    expect(text).toContain('On disk at: /fixtures/app.js');
  });
});

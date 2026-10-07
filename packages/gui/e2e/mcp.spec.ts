import { test, expect } from '@playwright/test';
import { MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

/**
 * E2E spec — MCP server management UI (mock window.electron).
 *
 * Verifies the full add / list / edit / toggle / delete / validation / error
 * surface of the MCP settings section through an injected
 * window.electron mock (no real MCP processes involved):
 *
 *  1. Add stdio server → appears in list with name + "stdio" badge
 *  2. Add http server → appears in list with name + "http" badge
 *  3. Delete server → removed from list (empty state)
 *  4. Toggle enabled → switch flips, mcpSetEnabled called with new state
 *  5. Add with empty name → validation error, not added
 *  6. Add stdio with empty command → validation error
 *  7. Empty list → "No MCP servers configured"
 *  8. Add rejected by IPC → error snackbar
 *  9. Dialog type toggle switches Command ↔ URL fields
 * 10. Edit server → prefilled dialog, mcpUpdate called, row renamed
 * 11. Stuck yellow (connecting) → green without user action (data:changed push)
 * 12. Error state → visible error caption + Retry → reconnect path
 * 13. Edit rejected by IPC → dialog stays open + error snackbar
 * 14. Add with tool-call limit 0 / 10000 → stored verbatim (0 = unlimited, no upper bound)
 * 15. Add with an invalid limit (-1 / abc) → validation error, not added
 * 16. Edit a server with limit 0 → field prefills 0 (not 8), Save submits 0
 */

/** Seed a deterministic server + status pair (connected). */
const SEED_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'connected',
  tools: [{ name: 'echo', description: 'seed tool', inputSchema: { type: 'object' } }],
});
`;

/** Seed a deterministic connected server whose per-turn tool-call limit is 0 (unlimited).
 * The absolute-path command settles `connected` under the mock connect rule —
 * a `node …` command would stay `connecting` (manual-flip contract) and the
 * Save round-trip would leave the dot stuck amber. */
const SEED_ZERO_LIMIT_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: '/opt/seeded/mcp-seed.js',
  enabled: true,
  maxToolCalls: 0,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'connected',
  tools: [{ name: 'echo', description: 'seed tool', inputSchema: { type: 'object' } }],
});
`;

/** Seed the server in the stuck-yellow (connecting) state. */
const CONNECTING_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: 'node seeded.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'connecting',
});
`;

/** Seed the server in the error state with a visible message. */
const ERROR_SNIPPET = `
window.electron.__mcpServers.push({
  id: 'srv-seed-1',
  name: 'Seeded',
  type: 'stdio',
  command: 'node mcp-wrapper.js',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
});
window.electron.__mcpStatus.push({
  serverId: 'srv-seed-1',
  status: 'error',
  error: 'Command not found: mcp-wrapper. Check that it is installed and available on PATH.',
});
`;

/** Reject every mcpAdd with the given message. */
const ADD_ERROR_SNIPPET = (message: string) => `
window.electron.__mcpAddError = ${JSON.stringify(message)};
`;

/** Reject every mcpUpdate with the given message. */
const UPDATE_ERROR_SNIPPET = (message: string) => `
window.electron.__mcpUpdateError = ${JSON.stringify(message)};
`;

test.describe('MCP server management (mock)', () => {
  async function setupPage(
    page: import('@playwright/test').Page,
    opts?: {
      seed?: boolean;
      seedZeroLimit?: boolean;
      addError?: string;
      updateError?: string;
      connecting?: boolean;
      error?: boolean;
    },
  ) {
    let snippet = '';
    if (opts?.seed) snippet += SEED_SNIPPET;
    if (opts?.seedZeroLimit) snippet += SEED_ZERO_LIMIT_SNIPPET;
    if (opts?.connecting) snippet += CONNECTING_SNIPPET;
    if (opts?.error) snippet += ERROR_SNIPPET;
    if (opts?.addError) snippet += ADD_ERROR_SNIPPET(opts.addError);
    if (opts?.updateError) snippet += UPDATE_ERROR_SNIPPET(opts.updateError);
    await page.addInitScript(MOCK_ELECTRON_SCRIPT + snippet);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await new Promise((r) => setTimeout(r, 500));
  }

  /** Open Settings dialog → MCP Servers section is visible. */
  async function openMcpSection(page: import('@playwright/test').Page) {
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText('MCP Servers', { exact: true })).toBeVisible({ timeout: 5000 });
  }

  test('empty list → "No MCP servers configured" visible', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);
    await expect(page.getByText('No MCP servers configured')).toBeVisible();
  });

  test('add stdio server → appears in list with name + stdio badge', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    await page.getByLabel('Name').fill('Echo Stdio');
    await page.getByLabel('Command').fill('node echo.js --port 9000');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Echo Stdio')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('stdio', { exact: true })).toBeVisible();
  });

  test('add http server → appears in list with name + http badge', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    // Switch transport to http
    await page.getByRole('combobox', { name: /Transport/ }).click();
    await page.getByRole('option', { name: 'http(s)' }).click();

    await page.getByLabel('Name').fill('Remote Http');
    await page.getByLabel('URL').fill('http://localhost:9001/mcp');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Remote Http')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('http', { exact: true })).toBeVisible();
  });

  test('delete server → removed from list (empty state)', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Delete Seeded' }).click();

    await expect(page.getByText('No MCP servers configured')).toBeVisible({ timeout: 5000 });
    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  test('toggle enabled → switch flips and mcpSetEnabled called with new state', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);

    // Each server row carries two switches (attachment access, then enabled),
    // so address the one under test by its label.
    const checkbox = page.getByLabel('Enable Seeded');
    await expect(checkbox).toBeChecked();

    await checkbox.click();

    // Store reloads after the toggle — the switch reflects the new state
    await expect(checkbox).not.toBeChecked({ timeout: 5000 });
    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __setEnabledCalls: Array<{ id: string; enabled: boolean }> } }).electron.__setEnabledCalls,
    );
    expect(calls).toEqual([{ id: 'srv-seed-1', enabled: false }]);
  });

  test('add with empty name → validation error, server not added', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Command').fill('node x.js');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Name is required')).toBeVisible();
    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  // 'add stdio with empty command → validation error' previously lived here,
  // exercising the exact same code path (and E2E harness) as the empty-name
  // case above with a different field — the field-level rule itself is
  // already covered by McpServerForm.test.tsx's unit tests, so one e2e smoke
  // test proving errors surface through the real Add Server flow is enough.

  test('add rejected by IPC → error snackbar shown', async ({ page }) => {
    await setupPage(page, { addError: 'Duplicate server name' });
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('Dup');
    await page.getByLabel('Command').fill('node dup.js');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Duplicate server name')).toBeVisible({ timeout: 5000 });
  });

  test('dialog type toggle switches between Command and URL fields', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await expect(page.getByText('Add MCP Server')).toBeVisible({ timeout: 5000 });

    // stdio by default
    await expect(page.getByLabel('Command')).toBeVisible();
    await expect(page.getByLabel('URL')).toHaveCount(0);

    await page.getByRole('combobox', { name: /Transport/ }).click();
    await page.getByRole('option', { name: 'http(s)' }).click();

    await expect(page.getByLabel('URL')).toBeVisible();
    await expect(page.getByLabel('Command')).toHaveCount(0);
  });

  test('edit server → prefilled dialog, mcpUpdate called, row renamed', async ({ page }) => {
    await setupPage(page, { seed: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Edit Seeded' }).click();
    await expect(page.getByText('Edit MCP Server')).toBeVisible({ timeout: 5000 });
    // Prefilled from the server record
    await expect(page.getByLabel('Name')).toHaveValue('Seeded');
    await expect(page.getByLabel('Command')).toHaveValue('node seeded.js');

    await page.getByLabel('Name').fill('Renamed');
    await page.getByRole('button', { name: 'Save' }).click();

    // The mock's mcpUpdate set the status to `connecting` — the row text
    // and the dot update via the `data:changed` push (no user action,
    // no poll), and the dot stays amber until the status settles.
    await expect(page.getByText('Renamed')).toBeVisible({ timeout: 5000 });
    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'connecting');

    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __mcpUpdateCalls: Array<{ id: string; input: Record<string, unknown> }> } }).electron.__mcpUpdateCalls,
    );
    expect(calls).toEqual([
      {
        id: 'srv-seed-1',
        input: {
          name: 'Renamed',
          type: 'stdio',
          command: 'node seeded.js',
          url: undefined,
          enabled: true,
          headers: undefined,
          allowAttachments: true,
          // The seeded server carries no maxToolCalls → the form prefills the
          // default '8' and always submits a parsed value.
          maxToolCalls: 8,
        },
      },
    ]);
  });

  test('add server with tool-call limit 0 → stored as 0 (unlimited, not the default)', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('Unlimited Echo');
    await page.getByLabel('Command').fill('node unlimited.js');
    await page.getByLabel('Tool call limit').fill('0');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Unlimited Echo')).toBeVisible({ timeout: 5000 });
    const state = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: {
          __mcpAddCalls: Array<{ id: string; input: Record<string, unknown> }>;
          __mcpServers: Array<Record<string, unknown>>;
        };
      }).electron;
      return { addCalls: electron.__mcpAddCalls, servers: electron.__mcpServers };
    });
    expect(state.addCalls).toHaveLength(1);
    expect(state.addCalls[0].input.maxToolCalls).toBe(0);
    // The stored record carries 0 too — the falsy value must not collapse to 8.
    expect(state.servers[0].maxToolCalls).toBe(0);
  });

  test('add server with a large tool-call limit (10000) → accepted (no upper bound)', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('Big Limit');
    await page.getByLabel('Command').fill('node big.js');
    await page.getByLabel('Tool call limit').fill('10000');
    await page.getByRole('button', { name: 'Add', exact: true }).click();

    await expect(page.getByText('Big Limit')).toBeVisible({ timeout: 5000 });
    const state = await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: {
          __mcpAddCalls: Array<{ id: string; input: Record<string, unknown> }>;
          __mcpServers: Array<Record<string, unknown>>;
        };
      }).electron;
      return { addCalls: electron.__mcpAddCalls, servers: electron.__mcpServers };
    });
    expect(state.addCalls[0].input.maxToolCalls).toBe(10000);
    expect(state.servers[0].maxToolCalls).toBe(10000);
  });

  test('add with an invalid tool-call limit (-1, then abc) → validation error, server not added', async ({ page }) => {
    await setupPage(page);
    await openMcpSection(page);

    await page.getByRole('button', { name: 'Add Server' }).click();
    await page.getByLabel('Name').fill('Bad Limit');
    await page.getByLabel('Command').fill('node bad.js');

    await page.getByLabel('Tool call limit').fill('-1');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeVisible();

    // The dialog stays open — fix the field and try a non-numeric value too.
    await page.getByLabel('Tool call limit').fill('abc');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('Tool call limit must be 0 (unlimited) or a positive integer')).toBeVisible();

    const count = await page.evaluate(() => (window as unknown as { electron: { __mcpServers: unknown[] } }).electron.__mcpServers.length);
    expect(count).toBe(0);
  });

  test('edit a server with limit 0 → field prefills 0 (not 8) and Save submits maxToolCalls: 0', async ({ page }) => {
    await setupPage(page, { seedZeroLimit: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Edit Seeded' }).click();
    await expect(page.getByText('Edit MCP Server')).toBeVisible({ timeout: 5000 });
    // 0 is falsy — the prefill must keep it 0, not fall back to the default 8.
    await expect(page.getByLabel('Tool call limit')).toHaveValue('0');

    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Edit MCP Server')).toHaveCount(0, { timeout: 5000 });

    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __mcpUpdateCalls: Array<{ id: string; input: Record<string, unknown> }> } }).electron.__mcpUpdateCalls,
    );
    expect(calls).toEqual([
      {
        id: 'srv-seed-1',
        input: expect.objectContaining({ maxToolCalls: 0 }),
      },
    ]);
  });

  test('stuck yellow (connecting) → green without user action (settle-poll)', async ({ page }) => {
    await setupPage(page, { connecting: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'connecting');

    // The backend "connects" — the `data:changed` broadcast (emitted here
    // to mirror the main process's setStatus notify) picks the status up;
    // NO user action.
    await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { __mcpStatus: Array<Record<string, unknown>>; __emitDataChanged: (p: { domain: string }) => void };
      }).electron;
      const st = electron.__mcpStatus[0];
      st.status = 'connected';
      st.tools = [{ name: 'echo', description: 'mock tool', inputSchema: { type: 'object' } }];
      electron.__emitDataChanged({ domain: 'mcp' });
    });

    await expect(dot).toHaveAttribute('data-status', 'connected', { timeout: 10000 });
  });

  test('error state → visible error caption + Retry triggers the reconnect path', async ({ page }) => {
    await setupPage(page, { error: true });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    // Red dot + inline error caption (not just a hover tooltip) + Retry icon
    const dot = page.getByTestId('mcp-status-dot-srv-seed-1');
    await expect(dot).toHaveAttribute('data-status', 'error');
    await expect(page.getByTestId('mcp-error-caption')).toContainText('Command not found: mcp-wrapper');

    await page.getByRole('button', { name: 'Retry Seeded' }).click();

    // The reconnect path: mcpConnect ran (mock set the entry to connecting).
    await expect(dot).toHaveAttribute('data-status', 'connecting', { timeout: 5000 });

    // …and it completes: the `data:changed` broadcast turns it green.
    await page.evaluate(() => {
      const electron = (window as unknown as {
        electron: { __mcpStatus: Array<Record<string, unknown>>; __emitDataChanged: (p: { domain: string }) => void };
      }).electron;
      const st = electron.__mcpStatus[0];
      st.status = 'connected';
      st.tools = [{ name: 'echo', description: 'mock tool', inputSchema: { type: 'object' } }];
      electron.__emitDataChanged({ domain: 'mcp' });
    });
    await expect(dot).toHaveAttribute('data-status', 'connected', { timeout: 10000 });
    // Settled → the Retry icon is gone (it is only rendered in the error state).
    await expect(page.getByRole('button', { name: 'Retry Seeded' })).toHaveCount(0);
  });

  test('edit rejected by IPC → dialog stays open + error toast shown', async ({ page }) => {
    await setupPage(page, { seed: true, updateError: 'name already in use' });
    await openMcpSection(page);
    await expect(page.getByText('Seeded')).toBeVisible();

    await page.getByRole('button', { name: 'Edit Seeded' }).click();
    await expect(page.getByText('Edit MCP Server')).toBeVisible({ timeout: 5000 });
    await page.getByLabel('Name').fill('Dup');
    await page.getByRole('button', { name: 'Save' }).click();

    // The store raises the failure on the shared toast queue, and the dialog
    // STAYS OPEN (unlike a successful edit) so the form can be fixed —
    // `updateServer` resolving to false is what keeps it open. (The mock
    // rejects with the raw message — the real IPC handler adds the
    // "Failed to update MCP server:" prefix.)
    await expect(page.getByTestId('toast')).toContainText('name already in use', { timeout: 5000 });
    await expect(page.getByText('Edit MCP Server')).toBeVisible();

    const calls = await page.evaluate(() =>
      (window as unknown as { electron: { __mcpUpdateCalls: unknown[] } }).electron.__mcpUpdateCalls,
    );
    expect(calls).toEqual([]);
  });
});

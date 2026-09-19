import { test, expect } from '@playwright/test';
import path from 'path';
import { DEFAULT_ENDPOINT, MOCK_ELECTRON_SCRIPT } from './helpers/mock-electron';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PROJECT_ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..', '..', '..');

/**
 * The stdio MCP echo fixture — one tool (`echo`) returning its input. The
 * shared mock recognizes it by this file name and settles `connected` with
 * the echo tool (no real MCP process is spawned).
 */
const ECHO_FIXTURE = path.join(PROJECT_ROOT, 'packages', 'gui', 'e2e', 'fixtures', 'mcp-echo-server.mjs');

/** Unique per run so repeated e2e runs don't collide with stale rows. */
const RUN_SUFFIX = Date.now().toString(36);

/**
 * MCP IPC — full user flow (mock profile).
 *
 * Drives the real mcpStore + chatStore against the shared deterministic
 * window.electron mock (e2e/helpers/mock-electron.ts):
 *  – add / list / delete / toggle persistence
 *  – connect rules: echo fixture → connected + `echo` tool; known runtime →
 *    stays `connecting`; bare unknown token → async `error` with the
 *    friendly ENOENT text (describeMcpConnectError contract)
 *  – the agentic tool-call round: tool-call → tool-result StreamEvents (the
 *    echoed string) → canned assistant text
 *  – the per-server tool-call limit scene: `__toolLoopRounds = L + 1` mirrors
 *    the main-process round budget (L = the server's maxToolCalls, 0 = unlimited)
 *
 * No Electron, no MCP SDK, no child processes — fully offline.
 */
test.describe('MCP IPC (mock + stdio fixture rules)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(MOCK_ELECTRON_SCRIPT);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await sleep(500);
  });

  /** Add the echo fixture server (unique name per run) and return its id. */
  async function addEchoServer(
    page: import('@playwright/test').Page,
    name: string,
    enabled = true,
    maxToolCalls?: number,
  ): Promise<string> {
    return page.evaluate(
      async (args: { n: string; fixture: string; en: boolean; l?: number }) => {
        const electron = (window as unknown as { electron: { mcpAdd: (i: object) => Promise<{ id: string }> } }).electron;
        const server = await electron.mcpAdd({
          name: args.n,
          type: 'stdio',
          command: `node ${args.fixture}`,
          enabled: args.en,
          ...(args.l !== undefined ? { maxToolCalls: args.l } : {}),
        });
        return server.id;
      },
      { n: name, fixture: ECHO_FIXTURE, en: enabled, l: maxToolCalls },
    );
  }

  async function listServers(page: import('@playwright/test').Page): Promise<Array<{ id: string; name: string; enabled: boolean }>> {
    return page.evaluate(() =>
      (window as unknown as { electron: { mcpList: () => Promise<Array<{ id: string; name: string; enabled: boolean }>> } })
        .electron.mcpList(),
    );
  }

  async function deleteServer(page: import('@playwright/test').Page, id: string): Promise<void> {
    await page.evaluate(
      (serverId: string) =>
        (window as unknown as { electron: { mcpDelete: (id: string) => Promise<void> } }).electron.mcpDelete(serverId),
      id,
    );
  }

  /** Add a stdio server with an arbitrary command line (unique name per run). */
  async function addStdioServer(page: import('@playwright/test').Page, name: string, command: string, enabled = true): Promise<string> {
    return page.evaluate(
      async (args: { n: string; c: string; en: boolean }) => {
        const electron = (window as unknown as { electron: { mcpAdd: (i: object) => Promise<{ id: string }> } }).electron;
        const server = await electron.mcpAdd({
          name: args.n,
          type: 'stdio',
          command: args.c,
          enabled: args.en,
        });
        return server.id;
      },
      { n: name, c: command, en: enabled },
    );
  }

  async function connectServerById(
    page: import('@playwright/test').Page,
    id: string,
  ): Promise<{ serverId: string; status: string; error?: string; tools?: Array<{ name: string }> }> {
    return page.evaluate(
      (serverId: string) =>
        (window as unknown as {
          electron: {
            mcpConnect: (id: string) => Promise<{
              serverId: string;
              status: string;
              error?: string;
              tools?: Array<{ name: string }>;
            }>;
          };
        }).electron.mcpConnect(serverId),
      id,
    );
  }

  async function statusFor(
    page: import('@playwright/test').Page,
    id: string,
  ): Promise<{ serverId: string; status: string; error?: string; tools?: Array<{ name: string }> } | undefined> {
    const all = await page.evaluate(
      () =>
        (window as unknown as {
          electron: {
            mcpStatus: () => Promise<
              Array<{ serverId: string; status: string; error?: string; tools?: Array<{ name: string }> }>
            >;
          };
        }).electron.mcpStatus(),
    );
    return all.find((s) => s.serverId === id);
  }

  async function updateServer(page: import('@playwright/test').Page, id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return page.evaluate(
      (args: { id: string; input: Record<string, unknown> }) =>
        (window as unknown as {
          electron: { mcpUpdate: (id: string, input: object) => Promise<Record<string, unknown>> };
        }).electron.mcpUpdate(args.id, args.input),
      { id, input },
    );
  }

  test('add MCP server via IPC → persisted (verify via mcpList)', async ({ page }) => {
    const name = `echo-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    const servers = await listServers(page);
    expect(servers).toContainEqual(expect.objectContaining({ id, name, enabled: true }));
    // Clean up so the next test starts from a known state
    await deleteServer(page, id);
    expect(await listServers(page)).not.toContainEqual(expect.objectContaining({ id }));
  });

  test('MCP status endpoint → valid McpServerStatus[]; fixture connects and lists the echo tool', async ({ page }) => {
    const name = `status-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    try {
      // `mcp:connect` on the echo fixture settles `connected` + the echo tool.
      const status = await connectServerById(page, id);
      expect(status.serverId).toBe(id);
      expect(status.status).toBe('connected');
      expect(status.tools).toHaveLength(1);
      expect(status.tools?.[0]?.name).toBe('echo');

      // The list endpoint returns valid McpServerStatus[] shapes.
      const all = await page.evaluate(
        () =>
          (window as unknown as {
            electron: { mcpStatus: () => Promise<Array<{ serverId: string; status: string }>> };
          }).electron.mcpStatus(),
      );
      expect(Array.isArray(all)).toBe(true);
      for (const entry of all) {
        expect(typeof entry.serverId).toBe('string');
        expect(['connected', 'disconnected', 'connecting', 'error']).toContain(entry.status);
      }
      expect(all).toContainEqual(expect.objectContaining({ serverId: id, status: 'connected' }));
    } finally {
      await deleteServer(page, id);
    }
  });

  test('delete MCP server via IPC → not in list (verify via mcpList)', async ({ page }) => {
    const name = `del-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    expect(await listServers(page)).toContainEqual(expect.objectContaining({ id }));

    await deleteServer(page, id);

    expect(await listServers(page)).not.toContainEqual(expect.objectContaining({ id }));
  });

  test('toggle MCP server enabled via IPC → record updated', async ({ page }) => {
    const name = `toggle-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name, false);
    expect(await listServers(page)).toContainEqual(expect.objectContaining({ id, enabled: false }));

    await page.evaluate(
      (args: { id: string; en: boolean }) =>
        (window as unknown as {
          electron: { mcpSetEnabled: (id: string, enabled: boolean) => Promise<void> };
        }).electron.mcpSetEnabled(args.id, args.en),
      { id, en: true },
    );
    expect(await listServers(page)).toContainEqual(expect.objectContaining({ id, enabled: true }));

    await page.evaluate(
      (args: { id: string; en: boolean }) =>
        (window as unknown as {
          electron: { mcpSetEnabled: (id: string, enabled: boolean) => Promise<void> };
        }).electron.mcpSetEnabled(args.id, args.en),
      { id, en: false },
    );
    expect(await listServers(page)).toContainEqual(expect.objectContaining({ id, enabled: false }));

    await deleteServer(page, id);
  });

  test('full chat with tool calling → tool-call event received, assistant responds', async ({ page }) => {
    const name = `chat-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    let removeStream: (() => void) | null = null;
    try {
      // Make sure the fixture is connected before the chat round.
      const status = await connectServerById(page, id);
      expect(status.status).toBe('connected');

      const sessionName = `mcp-chat-${RUN_SUFFIX}`;
      const sessionId = await page.evaluate(
        (n: string) =>
          (window as unknown as {
            electron: { createSession: (name: string, model: string) => Promise<{ id: string }> };
          }).electron.createSession(n, ''),
        sessionName,
      );

      // One subscription captures the whole turn: tool progress, text and
      // failures all arrive as StreamEvents on the same channel.
      await page.evaluate((sid: string) => {
        const w = window as unknown as {
          electron: { onStreamEvent: (cb: (e: Record<string, any>) => void) => () => void };
          __toolEvents: unknown[];
          __streamChunks: string[];
          __streamErrors: unknown[];
          __removeStream?: () => void;
        };
        w.__toolEvents = [];
        w.__streamChunks = [];
        w.__streamErrors = [];
        w.__removeStream = w.electron.onStreamEvent((envelope) => {
          if (envelope.sessionId !== sid) return;
          const ev = envelope.event;
          if (ev.type === 'tool-call') w.__toolEvents.push({ kind: 'call', status: 'calling', ...ev });
          else if (ev.type === 'tool-result') w.__toolEvents.push({ kind: 'result', ...ev });
          else if (ev.type === 'text-delta') w.__streamChunks.push(ev.text);
          else if (ev.type === 'error') w.__streamErrors.push(ev);
        });
      }, sessionId.id);
      removeStream = await page.evaluate(() => {
        const fn = (window as unknown as { __removeStream?: () => void }).__removeStream;
        return () => fn?.();
      });

      // Kick off the stream — the user message contains the tool-loop trigger
      // that the mock recognizes when a connected echo fixture is present.
      await page.evaluate(
        (args: { sid: string; ep: string }) => {
          const electron = (
            window as unknown as {
              electron: {
                streamMessage: (
                  sessionId: string,
                  turnId: string,
                  messages: Array<{ role: string; content: string }>,
                  apiEndpoint: string,
                  temperature?: number,
                  maxTokens?: number,
                  model?: string,
                ) => void;
              };
            }
          ).electron;
          electron.streamMessage(
            args.sid,
            `turn-${args.sid}`,
            [
              {
                role: 'user',
                content:
                  'Use the echo tool exactly once with the input string "MCP-E2E-HELLO". After the tool returns, answer with the exact string it returned.',
              },
            ],
            args.ep,
            0.7,
            2048,
            '',
          );
        },
        { sid: sessionId.id, ep: DEFAULT_ENDPOINT },
      );

      // Poll for the tool-call + tool-result events (the mock emits them at
      // 200/400 ms — the deadline is generous anyway).
      let toolEvents: Array<Record<string, unknown>> = [];
      const deadline = Date.now() + 15000;
      let gotCall = false;
      let gotDoneResult = false;
      while (Date.now() < deadline && (!gotCall || !gotDoneResult)) {
        await sleep(200);
        toolEvents = await page.evaluate(
          () => (window as unknown as { __toolEvents: Array<Record<string, unknown>> }).__toolEvents,
        );
        // Match on the tool suffix and require the echoed string in the
        // result (proves the simulated stdio round-trip).
        gotCall = toolEvents.some(
          (e) => e.kind === 'call' && typeof e.toolName === 'string' && e.toolName.endsWith('__echo') && e.status === 'calling',
        );
        gotDoneResult = toolEvents.some(
          (e) =>
            e.kind === 'result' &&
            typeof e.toolName === 'string' &&
            e.toolName.endsWith('__echo') &&
            e.status === 'done' &&
            e.result === 'MCP-E2E-HELLO',
        );
      }

      expect(gotCall, 'expected a tool-call event for the echo tool; got: ' + JSON.stringify(toolEvents)).toBe(true);
      expect(gotDoneResult, 'expected a done tool-result event with the echoed string; got: ' + JSON.stringify(toolEvents)).toBe(true);

      // The assistant round must complete with non-empty streamed text.
      const doneDeadline = Date.now() + 15000;
      let chunks: string[] = [];
      while (Date.now() < doneDeadline) {
        chunks = await page.evaluate(
          () => (window as unknown as { __streamChunks: string[] }).__streamChunks,
        );
        if (chunks.join('').length > 0) break;
        await sleep(200);
      }
      const streamErrors = await page.evaluate(
        () => (window as unknown as { __streamErrors: unknown[] }).__streamErrors,
      );
      expect(
        chunks.join('').length > 0,
        'assistant produced no streamed text; streamErrors=' + JSON.stringify(streamErrors),
      ).toBe(true);
    } finally {
      removeStream?.();
      await deleteServer(page, id).catch(() => undefined);
    }
  });

  /** Subscribes once to the single stream channel; records tool events, text and done. */
  async function subscribeTurn(page: import('@playwright/test').Page, sessionId: string): Promise<() => void> {
    await page.evaluate((sid: string) => {
      const w = window as unknown as {
        electron: { onStreamEvent: (cb: (e: { sessionId: string; event: Record<string, any> }) => void) => () => void };
        __toolEvents: Array<Record<string, unknown>>;
        __streamChunks: string[];
        __doneEvents: Array<Record<string, unknown>>;
        __removeTurnStream?: () => void;
      };
      w.__toolEvents = [];
      w.__streamChunks = [];
      w.__doneEvents = [];
      w.__removeTurnStream = w.electron.onStreamEvent((envelope) => {
        if (envelope.sessionId !== sid) return;
        const ev = envelope.event;
        if (ev.type === 'tool-call') w.__toolEvents.push({ kind: 'call', ...ev });
        else if (ev.type === 'tool-result') w.__toolEvents.push({ kind: 'result', ...ev });
        else if (ev.type === 'text-delta') w.__streamChunks.push(ev.text);
        else if (ev.type === 'done') w.__doneEvents.push(ev);
      });
    }, sessionId);
    return () =>
      page.evaluate(() => {
        const fn = (window as unknown as { __removeTurnStream?: () => void }).__removeTurnStream;
        return void fn?.();
      });
  }

  /** Sends the trigger message that drives the mock tool-loop scene. */
  async function sendToolLoopMessage(page: import('@playwright/test').Page, sessionId: string): Promise<void> {
    await page.evaluate(
      (args: { sid: string; ep: string }) => {
        const electron = (
          window as unknown as {
            electron: {
              streamMessage: (
                sessionId: string,
                turnId: string,
                messages: Array<{ role: string; content: string }>,
                apiEndpoint: string,
                temperature?: number,
                maxTokens?: number,
                model?: string,
              ) => void;
            };
          }
        ).electron;
        electron.streamMessage(
          args.sid,
          `turn-${args.sid}`,
          [
            {
              role: 'user',
              content:
                'Use the echo tool exactly once with the input string "MCP-E2E-HELLO". After the tool returns, answer with the exact string it returned.',
            },
          ],
          args.ep,
          0.7,
          2048,
          '',
        );
      },
      { sid: sessionId, ep: DEFAULT_ENDPOINT },
    );
  }

  test('tool loop honors the per-server limit (L=2) → 3 chips: 2 done + 1 limit error; the turn still completes', async ({ page }) => {
    const name = `limit-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name, true, 2);
    let removeStream: (() => void) | null = null;
    try {
      const status = await connectServerById(page, id);
      expect(status.status).toBe('connected');

      const sessionId = await page.evaluate(
        (n: string) =>
          (window as unknown as { electron: { createSession: (name: string, model: string) => Promise<{ id: string }> } })
            .electron.createSession(n, ''),
        `mcp-limit-${RUN_SUFFIX}`,
      );

      // The main-process round budget for a finite limit L is L + 1 — mirror
      // it so the chip counts match what the real loop would produce.
      await page.evaluate(() => {
        (window as unknown as { electron: { __toolLoopRounds: number } }).electron.__toolLoopRounds = 3;
      });

      removeStream = await subscribeTurn(page, sessionId.id);
      await sendToolLoopMessage(page, sessionId.id);

      let toolEvents: Array<Record<string, unknown>> = [];
      let doneEvents: Array<Record<string, unknown>> = [];
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const state = await page.evaluate(() => {
          const w = window as unknown as {
            __toolEvents: Array<Record<string, unknown>>;
            __doneEvents: Array<Record<string, unknown>>;
          };
          return { tools: w.__toolEvents, done: w.__doneEvents };
        });
        toolEvents = state.tools;
        doneEvents = state.done;
        if (toolEvents.filter((e) => e.kind === 'result').length >= 3 && doneEvents.length >= 1) break;
        await sleep(200);
      }

      const results = toolEvents.filter((e) => e.kind === 'result');
      expect(results).toHaveLength(3);
      expect(results.filter((e) => e.status === 'done')).toHaveLength(2);
      const rejected = results.filter((e) => e.status === 'error');
      expect(rejected).toHaveLength(1);
      // The EXACT shared message — the sync guard against mcpToolCallLimitMessage.
      expect(rejected[0]?.error).toBe(`MCP tool-call limit for server "${name}" reached (2 per turn)`);
      expect(rejected[0]?.callId).toBe('call-mock-3');
      // The turn completes: the final answer streams after the rejected round.
      expect(doneEvents).toHaveLength(1);
      const chunks = await page.evaluate(() => (window as unknown as { __streamChunks: string[] }).__streamChunks);
      expect(chunks.join('').length > 0).toBe(true);
    } finally {
      removeStream?.();
      await deleteServer(page, id).catch(() => undefined);
    }
  });

  test('tool loop with limit 0 = unlimited → all 3 chips done, no limit error, turn completes', async ({ page }) => {
    const name = `unltd-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name, true, 0);
    let removeStream: (() => void) | null = null;
    try {
      const status = await connectServerById(page, id);
      expect(status.status).toBe('connected');

      const sessionId = await page.evaluate(
        (n: string) =>
          (window as unknown as { electron: { createSession: (name: string, model: string) => Promise<{ id: string }> } })
            .electron.createSession(n, ''),
        `mcp-unltd-${RUN_SUFFIX}`,
      );

      // Unlimited (0) → any round count works; 3 is the same shape as the
      // finite-limit scene so the contrast is direct.
      await page.evaluate(() => {
        (window as unknown as { electron: { __toolLoopRounds: number } }).electron.__toolLoopRounds = 3;
      });

      removeStream = await subscribeTurn(page, sessionId.id);
      await sendToolLoopMessage(page, sessionId.id);

      let toolEvents: Array<Record<string, unknown>> = [];
      let doneEvents: Array<Record<string, unknown>> = [];
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const state = await page.evaluate(() => {
          const w = window as unknown as {
            __toolEvents: Array<Record<string, unknown>>;
            __doneEvents: Array<Record<string, unknown>>;
          };
          return { tools: w.__toolEvents, done: w.__doneEvents };
        });
        toolEvents = state.tools;
        doneEvents = state.done;
        if (toolEvents.filter((e) => e.kind === 'result').length >= 3 && doneEvents.length >= 1) break;
        await sleep(200);
      }

      const results = toolEvents.filter((e) => e.kind === 'result');
      expect(results).toHaveLength(3);
      expect(results.every((e) => e.status === 'done')).toBe(true);
      expect(doneEvents).toHaveLength(1);
      const chunks = await page.evaluate(() => (window as unknown as { __streamChunks: string[] }).__streamChunks);
      expect(chunks.join('').length > 0).toBe(true);
    } finally {
      removeStream?.();
      await deleteServer(page, id).catch(() => undefined);
    }
  });

  test('ENOENT → friendly error text in the status (describeMcpConnectError contract)', async ({ page }) => {
    const missing = `lrd-chat-definitely-not-a-command-${RUN_SUFFIX}`;
    const name = `enoent-${RUN_SUFFIX}`;
    const id = await addStdioServer(page, name, missing);
    try {
      // Bare unknown token → the mock settles `error` asynchronously with the
      // friendly text (mirrors the real spawn ENOENT path).
      const status = await connectServerById(page, id);
      expect(status.status).toBe('error');
      expect(status.error).toMatch(/^Command not found: lrd-chat-definitely-not-a-command-/);
    } finally {
      await deleteServer(page, id);
    }
  });

  test('mcp:update via IPC → change persisted and the server reconnects (echo tool still listed)', async ({ page }) => {
    const name = `upd-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    const newName = `updnm-${RUN_SUFFIX}`;
    try {
      const initial = await connectServerById(page, id);
      expect(initial.status).toBe('connected');

      const updated = await updateServer(page, id, {
        name: newName,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: true,
      });
      expect(updated.name).toBe(newName);

      const servers = await listServers(page);
      expect(servers).toContainEqual(expect.objectContaining({ id, name: newName }));

      // The handler's fire-and-forget reconnect lands within the settle
      // window; poll mcpStatus until the id is connected again.
      const deadline = Date.now() + 10000;
      let entry = await statusFor(page, id);
      while (Date.now() < deadline && entry?.status !== 'connected') {
        await sleep(250);
        entry = await statusFor(page, id);
      }
      expect(entry?.status, 'expected reconnected status; got: ' + JSON.stringify(entry)).toBe('connected');
      expect(entry?.tools?.map((t) => t.name)).toContain('echo');
    } finally {
      await deleteServer(page, id);
    }
  });

  test('mcp:update to a disabled server → status settles to disconnected (no reconnect)', async ({ page }) => {
    const name = `dis-${RUN_SUFFIX}`;
    const id = await addEchoServer(page, name);
    const newName = `disnm-${RUN_SUFFIX}`;
    try {
      const initial = await connectServerById(page, id);
      expect(initial.status).toBe('connected');

      await updateServer(page, id, {
        name: newName,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: false,
      });

      const servers = await listServers(page);
      expect(servers).toContainEqual(expect.objectContaining({ id, enabled: false }));

      // The disconnect is final — never connecting/connected.
      const deadline = Date.now() + 5000;
      let entry = await statusFor(page, id);
      while (Date.now() < deadline && (entry?.status === 'connecting' || entry?.status === 'connected')) {
        await sleep(200);
        entry = await statusFor(page, id);
      }
      expect(entry?.status).toBe('disconnected');
    } finally {
      await deleteServer(page, id);
    }
  });

  test('mcp:update to an unknown id → rejects with "MCP server not found"', async ({ page }) => {
    const ghost = `ghost-${RUN_SUFFIX}`;
    await expect(
      updateServer(page, ghost, {
        name: `ghostnm-${RUN_SUFFIX}`,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: true,
      }),
    ).rejects.toThrow(`MCP server not found: ${ghost}`);
  });
});

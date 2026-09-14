import { test, expect, chromium } from '@playwright/test';
import { spawn } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import os from 'os';

const sleep = promisify(setTimeout);
const PROJECT_ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..', '..', '..');

/** The stdio MCP echo fixture — one tool (`echo`) returning its input. */
const ECHO_FIXTURE = path.join(PROJECT_ROOT, 'packages', 'gui', 'e2e', 'fixtures', 'mcp-echo-server.mjs');

const LM_STUDIO_ENDPOINT = 'http://localhost:8000/v1';

/** Unique per run so repeated e2e runs don't collide with stale rows. */
const RUN_SUFFIX = Date.now().toString(36);

/** Probe the live OpenAI-compatible backend (same gate as electron-ipc.spec.ts). */
async function getActiveBackend(): Promise<{ available: boolean; models: string[] }> {
  try {
    const response = await fetch(`${LM_STUDIO_ENDPOINT}/models`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { available: false, models: [] };
    const data = (await response.json()) as { data?: Array<{ id?: unknown }> };
    const models = (data.data || [])
      .map((m) => (typeof m?.id === 'string' ? m.id : ''))
      .filter((id) => id.length > 0);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

test.describe('MCP IPC (real Electron + stdio fixture)', () => {
  let electronProcess: ReturnType<typeof spawn>;
  let page: import('@playwright/test').Page;
  let browser: import('@playwright/test').Browser;
  let lmStudioAvailable = false;
  let activeModel = '';

  test.beforeAll(async () => {
    const backend = await getActiveBackend();
    lmStudioAvailable = backend.available;
    activeModel = backend.models[0] || '';
    if (!lmStudioAvailable) {
      console.log('AI endpoint not available — the gated tool-calling chat test will be skipped.');
    }

    electronProcess = spawn('npx', ['electron', 'out/main/main.js', '--remote-debugging-port=9222'], {
      cwd: PROJECT_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    // Wait for a CDP-served page on the Vite origin (dev.mjs may already
    // serve one on 9222 — either way the app under test is the same build).
    let found = false;
    for (let i = 0; i < 30 && !found; i++) {
      await sleep(1000);
      try {
        const response = await fetch('http://localhost:9222/json/list');
        const pages = (await response.json()) as Array<{ url: string }>;
        found = pages.some((p) => p.url.includes('5173'));
      } catch {
        // CDP not ready yet
      }
    }
    expect(found).toBe(true);

    browser = await chromium.connectOverCDP('http://localhost:9222');
    let target: import('@playwright/test').Page | null = null;
    for (let i = 0; i < 10 && !target; i++) {
      for (const ctx of browser.contexts()) {
        for (const p of ctx.pages()) {
          if (p.url().includes('5173') && !p.url().includes('devtools')) target = p;
        }
      }
      if (!target) await sleep(1000);
    }
    expect(target).not.toBeNull();
    if (!target) throw new Error('CDP page not found');
    page = target;
    await sleep(1000); // let the renderer finish mounting
  });

  test.afterAll(async () => {
    try {
      await browser.close();
    } catch {
      // already detached
    }
    if (electronProcess) {
      electronProcess.kill('SIGTERM');
      await sleep(1000);
      try {
        electronProcess.kill('SIGKILL');
      } catch {
        // already dead
      }
    }
  });

  /** Add the echo fixture server (unique name per run) and return its id. */
  async function addEchoServer(name: string, enabled = true): Promise<string> {
    const id = await page.evaluate(
      async (args: { n: string; fixture: string; en: boolean }) => {
        const electron = (window as unknown as { electron: { mcpAdd: (i: object) => Promise<{ id: string }> } }).electron;
        const server = await electron.mcpAdd({
          name: args.n,
          type: 'stdio',
          command: `node ${args.fixture}`,
          enabled: args.en,
        });
        return server.id;
      },
      { n: name, fixture: ECHO_FIXTURE, en: enabled },
    );
    return id;
  }

  async function listServers(): Promise<Array<{ id: string; name: string; enabled: boolean }>> {
    return page.evaluate(() =>
      (window as unknown as { electron: { mcpList: () => Promise<Array<{ id: string; name: string; enabled: boolean }>> } })
        .electron.mcpList(),
    );
  }

  async function deleteServer(id: string): Promise<void> {
    await page.evaluate(
      (serverId: string) =>
        (window as unknown as { electron: { mcpDelete: (id: string) => Promise<void> } }).electron.mcpDelete(serverId),
      id,
    );
  }

  test('add MCP server via IPC → persisted in DB (verify via mcpList)', async () => {
    const name = `echo-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    const servers = await listServers();
    expect(servers).toContainEqual(expect.objectContaining({ id, name, enabled: true }));
    // Clean up so the next test starts from a known state
    await deleteServer(id);
    expect(await listServers()).not.toContainEqual(expect.objectContaining({ id }));
  });

  test('MCP status endpoint → valid McpServerStatus[]; fixture connects and lists the echo tool', async () => {
    const name = `status-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    try {
      // `mcp:connect` awaits the real SDK connect (stdio spawn + initialize).
      const status = await page.evaluate(
        (serverId: string) =>
          (window as unknown as {
            electron: {
              mcpConnect: (id: string) => Promise<{ serverId: string; status: string; tools?: Array<{ name: string }> }>;
            };
          }).electron.mcpConnect(serverId),
        id,
      );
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
      await deleteServer(id);
    }
  });

  test('delete MCP server via IPC → not in DB (verify via mcpList)', async () => {
    const name = `del-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    expect(await listServers()).toContainEqual(expect.objectContaining({ id }));

    await deleteServer(id);

    expect(await listServers()).not.toContainEqual(expect.objectContaining({ id }));
  });

  test('toggle MCP server enabled via IPC → DB updated', async () => {
    const name = `toggle-${RUN_SUFFIX}`;
    const id = await addEchoServer(name, false);
    expect(await listServers()).toContainEqual(expect.objectContaining({ id, enabled: false }));

    await page.evaluate(
      (args: { id: string; en: boolean }) =>
        (window as unknown as {
          electron: { mcpSetEnabled: (id: string, enabled: boolean) => Promise<void> };
        }).electron.mcpSetEnabled(args.id, args.en),
      { id, en: true },
    );
    expect(await listServers()).toContainEqual(expect.objectContaining({ id, enabled: true }));

    await page.evaluate(
      (args: { id: string; en: boolean }) =>
        (window as unknown as {
          electron: { mcpSetEnabled: (id: string, enabled: boolean) => Promise<void> };
        }).electron.mcpSetEnabled(args.id, args.en),
      { id, en: false },
    );
    expect(await listServers()).toContainEqual(expect.objectContaining({ id, enabled: false }));

    await deleteServer(id);
  });

  test('full chat with tool calling → tool-call event received, assistant responds', async () => {
    test.skip(!lmStudioAvailable, 'no live OpenAI-compatible backend at ' + LM_STUDIO_ENDPOINT);
    test.setTimeout(180000);

    const name = `chat-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    let removeCall: (() => void) | null = null;
    let removeResult: (() => void) | null = null;
    try {
      // Make sure the fixture is connected before the chat round.
      const status = await page.evaluate(
        (serverId: string) =>
          (window as unknown as {
            electron: { mcpConnect: (id: string) => Promise<{ status: string }> };
          }).electron.mcpConnect(serverId),
        id,
      );
      expect(status.status).toBe('connected');

      // Other fixture servers from earlier tests in this run are still
      // connected; disconnect them so the model can only see THIS server's
      // echo tool (otherwise it may pick a sibling tool with a different
      // qualified name).
      const otherServers = await page.evaluate(
        () =>
          (window as unknown as {
            electron: { mcpList: () => Promise<Array<{ id: string }>> };
          }).electron.mcpList(),
      );
      for (const other of otherServers) {
        if (other.id !== id) {
          await page.evaluate(
            (serverId: string) =>
              (window as unknown as {
                electron: { mcpDisconnect: (id: string) => Promise<void> };
              }).electron.mcpDisconnect(serverId),
            other.id,
          );
        }
      }

      const sessionName = `mcp-chat-${RUN_SUFFIX}`;
      const sessionId = await page.evaluate(
        (n: string) =>
          (window as unknown as {
            electron: { createSession: (name: string, model: string) => Promise<{ id: string }> };
          }).electron.createSession(n, ''),
        sessionName,
      );

      // Capture tool-call progress events.
      await page.evaluate(() => {
        const w = window as unknown as {
          electron: {
            onStreamToolCall: (cb: (e: unknown) => void) => () => void;
            onStreamToolResult: (cb: (e: unknown) => void) => () => void;
          };
          __toolEvents: unknown[];
          __removeCall?: () => void;
          __removeResult?: () => void;
        };
        w.__toolEvents = [];
        w.__removeCall = w.electron.onStreamToolCall((e) =>
          w.__toolEvents.push({ kind: 'call', ...(e as Record<string, unknown>) }),
        );
        w.__removeResult = w.electron.onStreamToolResult((e) =>
          w.__toolEvents.push({ kind: 'result', ...(e as Record<string, unknown>) }),
        );
      });
      removeCall = await page.evaluate(() => {
        const fn = (window as unknown as { __removeCall?: () => void }).__removeCall;
        return () => fn?.();
      });
      removeResult = await page.evaluate(() => {
        const fn = (window as unknown as { __removeResult?: () => void }).__removeResult;
        return () => fn?.();
      });

      // Capture stream chunk + error events. (Persistence to the DB is the
      // renderer chatStore's job; this test drives streamMessage directly,
      // so "assistant responds" is asserted on the streamed chunks.)
      await page.evaluate((sid: string) => {
        const w = window as unknown as {
          electron: {
            onStreamChunk: (cb: (e: { sessionId: string; chunk: string }) => void) => () => void;
            onStreamError: (cb: (e: { sessionId: string; error: string }) => void) => () => void;
          };
          __streamChunks: string[];
          __streamErrors: unknown[];
        };
        w.__streamChunks = [];
        w.__streamErrors = [];
        w.electron.onStreamChunk((e) => {
          if (e.sessionId === sid) w.__streamChunks.push(e.chunk);
        });
        w.electron.onStreamError((e) => w.__streamErrors.push(e));
      }, sessionId.id);

      // Kick off the stream — the model is instructed to use the echo tool.
      await page.evaluate(
        (args: { sid: string; ep: string; model: string }) => {
          const electron = (
            window as unknown as {
              electron: {
                streamMessage: (
                  sessionId: string,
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
            args.model,
          );
        },
        { sid: sessionId.id, ep: LM_STUDIO_ENDPOINT, model: activeModel },
      );

      // Poll for the tool-call + tool-result events (the agentic loop does
      // two model rounds; allow generous time for both).
      let toolEvents: Array<Record<string, unknown>> = [];
      const deadline = Date.now() + 120000;
      let gotCall = false;
      let gotDoneResult = false;
      while (Date.now() < deadline && (!gotCall || !gotDoneResult)) {
        await sleep(2000);
        toolEvents = await page.evaluate(
          () => (window as unknown as { __toolEvents: Array<Record<string, unknown>> }).__toolEvents,
        );
        // All fixture servers in this run expose the same echo tool
        // (qualified `*__echo`), and the model may pick any connected
        // sibling — so match on the tool suffix and require the echoed
        // string in the result (proves the real stdio round-trip).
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
      // (Persistence to the DB is the renderer chatStore's job; this test
      // drives streamMessage directly, so "assistant responds" is asserted
      // on the streamed chunks.)
      const doneDeadline = Date.now() + 60000;
      let chunks: string[] = [];
      while (Date.now() < doneDeadline) {
        chunks = await page.evaluate(
          () => (window as unknown as { __streamChunks: string[] }).__streamChunks,
        );
        if (chunks.join('').length > 0) break;
        await sleep(2000);
      }
      const streamErrors = await page.evaluate(
        () => (window as unknown as { __streamErrors: unknown[] }).__streamErrors,
      );
      expect(
        chunks.join('').length > 0,
        'assistant produced no streamed text; streamErrors=' + JSON.stringify(streamErrors),
      ).toBe(true);
    } finally {
      removeCall?.();
      removeResult?.();
      await deleteServer(id).catch(() => undefined);
    }
  });

  /** Add a stdio server with an arbitrary command line (unique name per run). */
  async function addStdioServer(name: string, command: string, enabled = true): Promise<string> {
    const id = await page.evaluate(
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
    return id;
  }

  async function connectServerById(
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

  async function updateServer(id: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return page.evaluate(
      (args: { id: string; input: Record<string, unknown> }) =>
        (window as unknown as {
          electron: { mcpUpdate: (id: string, input: object) => Promise<Record<string, unknown>> };
        }).electron.mcpUpdate(args.id, args.input),
      { id, input },
    );
  }

  test('bare command resolves via the augmented PATH (fallback dir)', async () => {
    test.skip(process.platform === 'win32', 'PATH probe + fallback dirs are posix-only');

    // A unique bare name that is NOT on the test/electron process PATH — it
    // can only resolve because the main process always appends the static
    // fallback dirs (incl. ~/.local/bin) to the augmented spawn PATH.
    const linkName = `lrd-chat-e2e-node-${RUN_SUFFIX}`;
    const binDir = path.join(os.homedir(), '.local', 'bin');
    const linkPath = path.join(binDir, linkName);
    try {
      fs.mkdirSync(binDir, { recursive: true });
      try {
        fs.rmSync(linkPath, { force: true });
      } catch {
        // no pre-existing link
      }
      fs.symlinkSync(process.execPath, linkPath);

      const name = `bare-${RUN_SUFFIX}`;
      const id = await addStdioServer(name, `${linkName} ${ECHO_FIXTURE}`);
      try {
        const status = await connectServerById(id);
        expect(status.status).toBe('connected');
        expect(status.tools?.[0]?.name).toBe('echo');
      } finally {
        await deleteServer(id);
      }
    } finally {
      try {
        fs.rmSync(linkPath, { force: true });
      } catch {
        // best-effort cleanup
      }
    }
  });

  test('absolute-path stdio connect still works (env regression guard)', async () => {
    const name = `abs-${RUN_SUFFIX}`;
    const id = await addStdioServer(name, `${process.execPath} ${ECHO_FIXTURE}`);
    try {
      const status = await connectServerById(id);
      expect(status.status).toBe('connected');
      expect(status.tools?.[0]?.name).toBe('echo');
    } finally {
      await deleteServer(id);
    }
  });

  test('ENOENT → friendly error text in the status (describeMcpConnectError contract)', async () => {
    const missing = `lrd-chat-definitely-not-a-command-${RUN_SUFFIX}`;
    const name = `enoent-${RUN_SUFFIX}`;
    const id = await addStdioServer(name, missing);
    try {
      const status = await connectServerById(id);
      expect(status.status).toBe('error');
      expect(status.error).toMatch(/^Command not found: lrd-chat-definitely-not-a-command-/);
    } finally {
      await deleteServer(id);
    }
  });

  test('mcp:update via IPC → change persisted and the server reconnects (echo tool still listed)', async () => {
    const name = `upd-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    const newName = `updnm-${RUN_SUFFIX}`;
    try {
      const initial = await connectServerById(id);
      expect(initial.status).toBe('connected');

      const updated = await updateServer(id, {
        name: newName,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: true,
      });
      expect(updated.name).toBe(newName);

      const servers = await listServers();
      expect(servers).toContainEqual(expect.objectContaining({ id, name: newName }));

      // The handler's fire-and-forget reconnect lands within the settle
      // window; poll mcpStatus until the id is connected again.
      const deadline = Date.now() + 20000;
      let entry = await statusFor(id);
      while (Date.now() < deadline && entry?.status !== 'connected') {
        await sleep(1000);
        entry = await statusFor(id);
      }
      expect(entry?.status, 'expected reconnected status; got: ' + JSON.stringify(entry)).toBe('connected');
      expect(entry?.tools?.map((t) => t.name)).toContain('echo');
    } finally {
      await deleteServer(id);
    }
  });

  test('mcp:update to a disabled server → status settles to disconnected (no reconnect)', async () => {
    const name = `dis-${RUN_SUFFIX}`;
    const id = await addEchoServer(name);
    const newName = `disnm-${RUN_SUFFIX}`;
    try {
      const initial = await connectServerById(id);
      expect(initial.status).toBe('connected');

      await updateServer(id, {
        name: newName,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: false,
      });

      const servers = await listServers();
      expect(servers).toContainEqual(expect.objectContaining({ id, enabled: false }));

      // The handler's disconnect is final — never connecting/connected.
      const deadline = Date.now() + 5000;
      let entry = await statusFor(id);
      while (Date.now() < deadline && (entry?.status === 'connecting' || entry?.status === 'connected')) {
        await sleep(500);
        entry = await statusFor(id);
      }
      expect(entry?.status).toBe('disconnected');
    } finally {
      await deleteServer(id);
    }
  });

  test('mcp:update to an unknown id → rejects with "MCP server not found"', async () => {
    const ghost = `ghost-${RUN_SUFFIX}`;
    await expect(
      updateServer(ghost, {
        name: `ghostnm-${RUN_SUFFIX}`,
        type: 'stdio',
        command: `node ${ECHO_FIXTURE}`,
        enabled: true,
      }),
    ).rejects.toThrow(`MCP server not found: ${ghost}`);
  });
});

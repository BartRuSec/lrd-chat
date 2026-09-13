import { test, expect } from '@playwright/test';
import { spawn } from 'child_process';
import { promisify } from 'util';
import path from 'path';

const sleep = promisify(setTimeout);
const PROJECT_ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..', '..', '..');

// Points at whichever OpenAI-compatible backend is currently active.
// The user rotates between LM Studio / oMLX / MTPLX (one live at a time);
// the test suite probes whatever endpoint is configured here.
const LM_STUDIO_ENDPOINT = 'http://localhost:8000/v1';

// The model id currently active on this backend, discovered from /v1/models.
// Derived at runtime so the suite works against whichever of the user's
// backends (LM Studio / oMLX / MTPLX) is live — no hardcoded model.
let activeModel = '';

// Probe the live OpenAI-compatible backend for BOTH availability AND the
// model id to use in stream calls. We need the model because a backend may
// host exactly one model id, and an empty/unknown model makes the app fall
// back to the stale DEFAULT_MODEL (e.g. 'qwen/qwen3.6-35b-a3b'), which those
// backends reject with a 404. Probe /v1/models, not /v1/v1/models (ai.ts
// appends /models to the bare endpoint — the /v1/v1 route 404s).
async function getActiveBackend(): Promise<{ available: boolean; models: string[] }> {
  try {
    const response = await fetch(`${LM_STUDIO_ENDPOINT}/models`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) return { available: false, models: [] };
    const data = await response.json();
    const models = (data.data || [])
      .map((m: { id?: unknown }) => (typeof m?.id === 'string' ? m.id : ''))
      .filter((id: string) => id.length > 0);
    return { available: true, models };
  } catch {
    return { available: false, models: [] };
  }
}

test.describe('Electron IPC Bridge — Full User Flow', () => {
  let electronProcess: ReturnType<typeof spawn>;
  let wsUrl: string | null = null;
  let lmStudioAvailable = false;

  // Dead endpoint for connection-gate tests — nothing listens on this port.
  const DEAD_ENDPOINT = 'http://localhost:19999/v1';

  test.beforeAll(async () => {
    console.log('Checking AI endpoint availability...');
    const backend = await getActiveBackend();
    lmStudioAvailable = backend.available;
    activeModel = backend.models[0] || '';
    if (!lmStudioAvailable) {
      console.error(`AI endpoint is not available at ${LM_STUDIO_ENDPOINT}`);
      console.error('Ensure one of your backends (LM Studio / oMLX / MTPLX) is running and serving /v1/models on that port.');
      console.error('Skipping IPC tests until the AI endpoint is available.');
    } else {
      console.log('AI endpoint is available (active model: ' + (activeModel || 'none found'));
    }

    electronProcess = spawn('npx', ['electron', 'out/main/main.js', '--remote-debugging-port=9222'], {
      cwd: PROJECT_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      try {
        const response = await fetch('http://localhost:9222/json/list');
        const pages = await response.json();
        const page = pages.find((p: { url: string; webSocketDebuggerUrl: string }) => p.url.includes('5173'));
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          console.log('Electron loaded, WebSocket URL:', wsUrl);
          break;
        }
      } catch {
        // DevTools not ready yet
      }
    }

    expect(wsUrl).toBeTruthy();
  });

  test.afterAll(async () => {
    if (electronProcess) {
      electronProcess.kill('SIGTERM');
      await sleep(1000);
      electronProcess.kill('SIGKILL');
    }
  });

  // ── Helpers ──────────────────────────────────────────────────────────────

  // Helper: connect to Electron page via CDP
  async function getPage() {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.connectOverCDP(`http://localhost:9222`);

    let targetPage: any = null;
    let retryCount = 0;
    const maxRetries = 10;

    while (retryCount < maxRetries) {
      const contexts = browser.contexts();
      for (const ctx of contexts) {
        for (const page of ctx.pages()) {
          const pageUrl = page.url();
          if (pageUrl.includes('5173') && !pageUrl.includes('devtools')) {
            targetPage = page;
            break;
          }
        }
        if (targetPage) break;
      }
      if (targetPage) break;

      retryCount++;
      await sleep(1000);
    }

    if (!targetPage) {
      await browser.close();
      throw new Error('Failed to find Electron page on port 5173 after ' + maxRetries + ' retries');
    }

    return { page: targetPage, browser };
  }

  // Helper: kill and re-spawn the Electron process, wait for CDP.
  // Used by the restart-mid-generation test.
  async function restartElectron() {
    if (electronProcess) {
      electronProcess.kill('SIGTERM');
      await sleep(1500);
      try { electronProcess.kill('SIGKILL'); } catch { /* already dead */ }
    }

    electronProcess = spawn('npx', ['electron', 'out/main/main.js', '--remote-debugging-port=9222'], {
      cwd: PROJECT_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    wsUrl = null;
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      try {
        const response = await fetch('http://localhost:9222/json/list');
        const pages = await response.json();
        const page = pages.find((p: { url: string; webSocketDebuggerUrl: string }) => p.url.includes('5173'));
        if (page) {
          wsUrl = page.webSocketDebuggerUrl;
          console.log('Electron restarted, WebSocket URL:', wsUrl);
          return;
        }
      } catch {
        // DevTools not ready yet
      }
    }
    throw new Error('Electron failed to restart within 30s');
  }

  // Helper: ensure the settings store has a valid apiEndpoint + selectedModel in localStorage.
  // The zustand persist format: { state: { apiEndpoint, ... }, version: 0 }
  async function ensureSettings(page: any, apiEndpoint: string, selectedModel: string = '') {
    // Pass the object so the callback's `({ ep, sm })` destructure receives
    // real values. (Previously a bare string was passed, so ep/sm were both
    // `undefined` and JSON.stringify silently DROPPED apiEndpoint +
    // selectedModel — leaving selectedModel='' after reload, so store-driven
    // sends fell back to DEFAULT_MODEL and 404'd on the oMLX backend.)
    await page.evaluate(
      ({ ep, sm }: { ep: string; sm: string }) => {
        const settings = {
          state: {
            apiEndpoint: ep,
            selectedModel: sm,
            systemPrompt: '',
            temperature: 0.7,
            maxTokens: 2048,
          },
          version: 0,
        };
        localStorage.setItem('lrd-chat-settings', JSON.stringify(settings));
      },
      { ep: apiEndpoint, sm: selectedModel },
    );
  }

  // Helper: create session via IPC
  async function createSession(page: any, name: string) {
    const result = await page.evaluate(async (n: string) => {
      try {
        const electron = (window as any).electron;
        if (!electron) return { error: 'electron not available' };
        const session = await electron.createSession(n, '');
        return { session, error: null };
      } catch (err: any) {
        return { session: null, error: err.message };
      }
    }, name);

    expect(result.error).toBeFalsy();
    expect(result.session).toBeTruthy();
    expect(result.session.name).toBe(name);
    return result.session;
  }

  // Helper: get all sessions
  async function getAllSessions(page: any) {
    return page.evaluate(async () => {
      const electron = (window as any).electron;
      return electron ? await electron.getAllSessions() : [];
    });
  }

  // Helper: delete session
  async function deleteSession(page: any, sessionId: string) {
    const result = await page.evaluate(async (id: string) => {
      try {
        const electron = (window as any).electron;
        if (!electron) return { error: 'electron not available' };
        await electron.deleteSession(id);
        return { error: null };
      } catch (err: any) {
        return { error: err.message };
      }
    }, sessionId);

    expect(result.error).toBeFalsy();
  }

  // Helper: get messages
  async function getMessages(page: any, sessionId: string) {
    return page.evaluate(async (id: string) => {
      const electron = (window as any).electron;
      return electron ? await electron.getMessages(id) : [];
    }, sessionId);
  }

  // Helper: stream message and wait for response — all in one page.evaluate
  // Must be a single evaluate call because listeners must be set up BEFORE the message is sent
  async function streamAndWaitForResponse(
    page: any,
    sessionId: string,
    content: string,
    temperature?: number,
    maxTokens?: number,
    model: string = activeModel,
    timeout: number = 30000
  ) {
    return page.evaluate(
      async ({ sId, c, temp, mt, mdl, ep, t }: { sId: string; c: string; temp?: number; mt?: number; mdl?: string; ep: string; t: number }) => {
        return new Promise<{ chunks: string[]; done: boolean; error: string | null; fullContent: string; model: string | null }>((resolve) => {
          const electron = (window as any).electron;
          const chunks: string[] = [];
          let done = false;
          let error: string | null = null;
          let fullContent = '';
          let doneModel: string | null = null;

          const removeChunk = electron.onStreamChunk((data: { sessionId: string; chunk: string }) => {
            if (data.sessionId === sId) {
              chunks.push(data.chunk);
              fullContent += data.chunk;
            }
          });

          const removeDone = electron.onStreamDone((data: { sessionId: string; content: string; model?: string }) => {
            if (data.sessionId === sId) {
              done = true;
              fullContent = data.content;
              doneModel = data.model ?? null;
            }
          });

          const removeError = electron.onStreamError((data: { sessionId: string; error: string }) => {
            if (data.sessionId === sId) {
              error = data.error;
              done = true;
            }
          });

          // Send message AFTER setting up listeners
          electron.streamMessage(sId, [{ role: 'user', content: c }], ep, temp, mt, mdl);

          const startTime = Date.now();
          const interval = setInterval(() => {
            if (done || Date.now() - startTime > t) {
              clearInterval(interval);
              removeChunk();
              removeDone();
              removeError();
              resolve({ chunks, done, error, fullContent, model: doneModel });
            }
          }, 50);
        });
      },
      { sId: sessionId, c: content, temp: temperature, mt: maxTokens, mdl: model, ep: LM_STUDIO_ENDPOINT, t: timeout }
    );
  }

  // ── Existing tests ───────────────────────────────────────────────────────

  test('full flow: create chat → send message → receive response → delete chat', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    console.log('Step 1: Creating session...');
    const session = await createSession(page, 'E2E Full Flow Test');
    expect(session.id).toBeTruthy();

    const sessions = await getAllSessions(page);
    expect(sessions.length).toBeGreaterThan(0);
    const foundSession = sessions.find((s: any) => s.id === session.id);
    expect(foundSession).toBeTruthy();
    expect(foundSession.name).toBe('E2E Full Flow Test');
    console.log('Session created:', session.id);

    console.log('Step 2: Sending message and waiting for response...');
    const testContent = 'Hello from E2E IPC test!';
    const streamResult = await streamAndWaitForResponse(page, session.id, testContent, undefined, undefined, undefined, 30000);
    console.log('Stream result:', { chunks: streamResult.chunks.length, done: streamResult.done, error: streamResult.error });

    expect(streamResult.done).toBe(true);
    expect(streamResult.error).toBeFalsy();
    expect(streamResult.chunks.length).toBeGreaterThan(0);
    const fullResponse = streamResult.fullContent;
    console.log('Full response:', fullResponse);

    console.log('Step 3: Persisting messages to DB...');
    const userMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'user', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: testContent });
    expect(userMsg).toBeTruthy();
    expect(userMsg.role).toBe('user');
    expect(userMsg.content).toBe(testContent);

    const assistantMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'assistant', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: fullResponse });
    expect(assistantMsg).toBeTruthy();
    expect(assistantMsg.role).toBe('assistant');

    console.log('Step 4: Deleting session...');
    await deleteSession(page, session.id);

    const sessionsAfterDelete = await getAllSessions(page);
    const stillExists = sessionsAfterDelete.some((s: any) => s.id === session.id);
    expect(stillExists).toBe(false);
    console.log('Session deleted successfully');

    await browser.close();
  });

  test('full flow: create multiple chats, send messages, delete one', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    console.log('Creating 3 sessions...');
    const session1 = await createSession(page, 'E2E Chat 1');
    const session2 = await createSession(page, 'E2E Chat 2');
    const session3 = await createSession(page, 'E2E Chat 3');

    const sessions = await getAllSessions(page);
    expect(sessions.length).toBeGreaterThanOrEqual(3);
    console.log('Sessions created:', sessions.length);

    console.log('Sending message to session 1...');
    const stream1 = await streamAndWaitForResponse(page, session1.id, 'Message to chat 1', undefined, undefined, undefined, 30000);
    expect(stream1.done).toBe(true);
    expect(stream1.chunks.length).toBeGreaterThan(0);
    console.log('Session 1 response:', stream1.fullContent.slice(0, 100));

    console.log('Sending message to session 2...');
    const stream2 = await streamAndWaitForResponse(page, session2.id, 'Message to chat 2', undefined, undefined, undefined, 30000);
    expect(stream2.done).toBe(true);
    expect(stream2.chunks.length).toBeGreaterThan(0);

    console.log('Deleting session 2...');
    await deleteSession(page, session2.id);

    const sessionsAfterDelete = await getAllSessions(page);
    const session2StillExists = sessionsAfterDelete.some((s: any) => s.id === session2.id);
    expect(session2StillExists).toBe(false);
    const session1StillExists = sessionsAfterDelete.some((s: any) => s.id === session1.id);
    expect(session1StillExists).toBe(true);
    const session3StillExists = sessionsAfterDelete.some((s: any) => s.id === session3.id);
    expect(session3StillExists).toBe(true);
    console.log('Only session 2 deleted, 1 and 3 remain');

    await deleteSession(page, session1.id);
    await deleteSession(page, session3.id);

    await browser.close();
  });

  test('full flow: error handling — invalid session ID', async () => {
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    console.log('Testing non-existent session...');
    const messages = await getMessages(page, 'non-existent-session-id');
    expect(Array.isArray(messages)).toBe(true);
    expect(messages.length).toBe(0);
    console.log('Handled gracefully: empty array for non-existent session');

    const result = await page.evaluate(async () => {
      try {
        const electron = (window as any).electron;
        await electron.deleteSession('non-existent-session-id');
        return { success: true, error: null };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    console.log('Delete non-existent session result:', result);

    await browser.close();
  });

  test('full lifecycle: create → message → recover → delete', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    let sessions = await getAllSessions(page);
    for (const s of sessions) {
      await deleteSession(page, s.id);
    }
    sessions = await getAllSessions(page);
    expect(sessions.length).toBe(0);

    const session = await createSession(page, 'Lifecycle Test');
    sessions = await getAllSessions(page);
    expect(sessions.length).toBe(1);

    const testContent = 'What is the capital of France?';
    const streamResult = await streamAndWaitForResponse(
      page, session.id, testContent, undefined, undefined, undefined, 30000
    );
    expect(streamResult.done).toBe(true);
    expect(streamResult.chunks.length).toBeGreaterThan(0);

    const userMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'user', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: testContent });
    expect(userMsg.role).toBe('user');

    const assistantMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'assistant', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: streamResult.fullContent });
    expect(assistantMsg.role).toBe('assistant');

    const messages = await getMessages(page, session.id);
    expect(messages.length).toBe(2);

    await deleteSession(page, session.id);
    sessions = await getAllSessions(page);
    expect(sessions.length).toBe(0);

    await browser.close();
  });

  // ── REWRITTEN: truly concurrent sessions (design §6.3) ──────────────────
  // All 3 streamMessage calls fire in a SINGLE page.evaluate without awaiting
  // between them — the streams are genuinely concurrent in the main process.

  test('multiple concurrent sessions with real LM Studio (truly concurrent)', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    const s1 = await createSession(page, 'Real IPC Concurrent 1');
    const s2 = await createSession(page, 'Real IPC Concurrent 2');
    const s3 = await createSession(page, 'Real IPC Concurrent 3');

    // Single evaluate: fire all 3 streams concurrently, wait for all to settle
    const [r1, r2, r3] = await page.evaluate(
      async ({ s1: id1, s2: id2, s3: id3, ep, t, mdl }: { s1: string; s2: string; s3: string; ep: string; t: number; mdl: string }) => {
        const electron = (window as any).electron;

        function collectStream(sessionId: string, content: string) {
          return new Promise<{ chunks: string[]; done: boolean; error: string | null; fullContent: string }>((resolve) => {
            const chunks: string[] = [];
            let done = false;
            let error: string | null = null;

            const removeChunk = electron.onStreamChunk((d: { sessionId: string; chunk: string }) => {
              if (d.sessionId === sessionId) chunks.push(d.chunk);
            });
            const removeDone = electron.onStreamDone((d: { sessionId: string; content: string }) => {
              if (d.sessionId === sessionId) { done = true; }
            });
            const removeError = electron.onStreamError((d: { sessionId: string; error: string }) => {
              if (d.sessionId === sessionId) { error = d.error; done = true; }
            });

            // Fire the stream (listeners already set up), targeting the active model (threaded in as an evaluate arg, not a closure var)
            electron.streamMessage(sessionId, [{ role: 'user', content }], ep, undefined, undefined, mdl);

            const startTime = Date.now();
            const interval = setInterval(() => {
              if (done || Date.now() - startTime > t) {
                clearInterval(interval);
                removeChunk();
                removeDone();
                removeError();
                resolve({ chunks, done, error, fullContent: chunks.join('') });
              }
            }, 50);
          });
        }

        // Fire all 3 concurrently — no awaits between
        const p1 = collectStream(id1, 'Concurrent message 1');
        const p2 = collectStream(id2, 'Concurrent message 2');
        const p3 = collectStream(id3, 'Concurrent message 3');
        return Promise.all([p1, p2, p3]);
      },
      { s1: s1.id, s2: s2.id, s3: s3.id, ep: LM_STUDIO_ENDPOINT, t: 60000, mdl: activeModel }
    );

    expect(r1.done && r2.done && r3.done).toBe(true);
    expect(r1.chunks.length > 0 && r2.chunks.length > 0 && r3.chunks.length > 0).toBe(true);

    // Verify all responses are unique (different prompts → different completions)
    expect(r1.fullContent).not.toBe(r2.fullContent);
    expect(r2.fullContent).not.toBe(r3.fullContent);

    console.log('Concurrent responses:', {
      len1: r1.fullContent.length,
      len2: r2.fullContent.length,
      len3: r3.fullContent.length,
    });

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);
    await deleteSession(page, s3.id);

    await browser.close();
  });

  // ── NEW: per-session abort (design §6.3) ─────────────────────────────────

  test('per-session abort: abort one stream, other completes', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // Wire the store-driven path to the active backend + its model, then reload
    // so the settings store re-reads selectedModel from localStorage. (The
    // app loads settings once at mount; settingsStore.switchModel only sets the
    // in-memory value, never localStorage, so persist-then-reload is the only
    // reliable way to hand the store-driven sendMessage() an explicit model.)
    await ensureSettings(page, LM_STUDIO_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    const s1 = await createSession(page, 'IPC Abort Test 1');
    const s2 = await createSession(page, 'IPC Abort Test 2');

    // C-1: s1/s2 were created via raw IPC AFTER the app's single mount-time
    // loadSessions() (App.tsx), so the session store's in-memory list is
    // stale. chatStore.sendMessage bails at its session-existence guard
    // (chatStore.ts:220) before any stream fires — refresh the list here so
    // the store-driven sends below are accepted (and the post-abort persist
    // path at chatStore.ts:330 sees the sessions too).
    await page.evaluate(async () => {
      await (window as any)._lrdChatSessionStore.getState().loadSessions();
    });

    // Raw IPC observation registered BEFORE the store fires anything —
    // captures the actual chunk/done/error events emitted by the main process
    // (independent of the store's own listener bookkeeping).
    await page.evaluate(() => {
      const electron = (window as any).electron;
      (window as any).__ipcObservation = {
        done: [] as string[],
        error: [] as string[],
        chunkChars: {} as Record<string, number>,
      };
      electron.onStreamChunk((d: { sessionId: string; chunk: string }) => {
        const o = (window as any).__ipcObservation;
        o.chunkChars[d.sessionId] = (o.chunkChars[d.sessionId] || 0) + d.chunk.length;
      });
      electron.onStreamDone((d: { sessionId: string }) => {
        (window as any).__ipcObservation.done.push(d.sessionId);
      });
      electron.onStreamError((d: { sessionId: string }) => {
        (window as any).__ipcObservation.error.push(d.sessionId);
      });
    });

    // Send to s1 through the REAL chat store (s1 is the active session).
    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, s1.id);
    await sleep(500);
    await page.evaluate((c: string) => {
      // Fire-and-forget: do NOT return the promise so evaluate resolves now.
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Abort me after 2 seconds');

    // Switch to s2 and send — s1 becomes a background generation.
    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, s2.id);
    await sleep(500);
    await page.evaluate((c: string) => {
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Let me complete fully');

    // Wait until s1 has actually started producing content (LM Studio may
    // take a moment before the first chunk), so the abort has partial
    // content to persist.
    await expect
      .poll(
        async () => {
          const obs = await page.evaluate(() => (window as any).__ipcObservation);
          return obs.chunkChars[s1.id] || 0;
        },
        { timeout: 45000 }
      )
      .toBeGreaterThan(0);

    // Abort s1 through the REAL chat store (design §6.3 / W-2c) — this
    // exercises BOTH halves: the IPC abort (main process stops only s1's
    // stream) and the GUI marker (the store persists partial content +
    // '⏹ Generation stopped' for s1).
    await page.evaluate((id: string) => {
      (window as any)._lrdChatStore.getState().abortSession(id);
    }, s1.id);

    // s1: generation-stopped marker persisted to s1 (DB-level assertion,
    // independent of which session is open in the UI).
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(page, s1.id);
          return msgs.filter((m: any) => m.role === 'system' && typeof m.content === 'string' && m.content.includes('Generation stopped')).length;
        },
        { timeout: 30000 }
      )
      .toBe(1);

    // s1: the PARTIAL content was persisted as an assistant message.
    const s1Msgs = await getMessages(page, s1.id);
    const s1Assistant = s1Msgs.find((m: any) => m.role === 'assistant');
    expect(s1Assistant).toBeTruthy();
    expect(s1Assistant.content.length).toBeGreaterThan(0);

    // s2: its stream must run to completion — exactly ONE real stream-done
    // event for s2 emitted by the main process.
    await expect
      .poll(
        async () => {
          const obs = await page.evaluate(() => (window as any).__ipcObservation);
          return obs.done.filter((id: string) => id === s2.id).length;
        },
        { timeout: 75000 }
      )
      .toBe(1);

    // s2: the full response was persisted to s2 (not an error line).
    const s2Msgs = await getMessages(page, s2.id);
    const s2Assistant = s2Msgs.find((m: any) => m.role === 'assistant');
    expect(s2Assistant).toBeTruthy();
    expect(s2Assistant.content.length).toBeGreaterThan(0);
    expect(s2Assistant.content.startsWith('[Generation failed:')).toBe(false);

    // The aborted stream must NOT have emitted a stream-done (the main
    // process suppresses it on abort), and no stream errors occurred.
    const obs = await page.evaluate(() => (window as any).__ipcObservation);
    expect(obs.done.filter((id: string) => id === s1.id).length).toBe(0);
    expect(obs.error.length).toBe(0);

    console.log('Per-session abort:', {
      s1: { partial: s1Assistant.content.length, marker: 'persisted', done: 0 },
      s2: { full: s2Assistant.content.length, done: 1 },
    });

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);

    await browser.close();
  });

  // ── NEW: restart mid-generation (design §6.3) ────────────────────────────

  test('restart mid-generation → recovery marker on next launch', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // 1. Create a session and start streaming
    const session = await createSession(page, 'IPC Restart Test');

    // Fire the stream (fire-and-forget) and persist the user message
    await page.evaluate(async ({ sId, c, ep, mdl }: { sId: string; c: string; ep: string; mdl: string }) => {
      const electron = (window as any).electron;
      // Persist user message so it survives the restart
      await electron.addMessage({
        id: crypto.randomUUID(),
        sessionId: sId,
        role: 'user',
        content: c,
        createdAt: Date.now(),
      });
      // Fire the stream — do NOT await completion, targeting the active model
      electron.streamMessage(sId, [{ role: 'user', content: c }], ep, undefined, undefined, mdl);
    }, { sId: session.id, c: 'Restart mid-generation test', ep: LM_STUDIO_ENDPOINT, mdl: activeModel });

    // Wait for the stream to actually start (give the main process time to
    // open the HTTP connection and start receiving chunks)
    await sleep(3000);

    // 2. PRE-KILL (design §6.3 / W-2a): the session must end with a BARE
    //    USER message — the invariant startup recovery relies on. The
    //    assistant response is still in flight in the main process and must
    //    not have been persisted yet.
    const preKill = await getMessages(page, session.id);
    expect(preKill.length).toBe(1);
    expect(preKill[preKill.length - 1].role).toBe('user');
    expect(preKill[preKill.length - 1].content).toBe('Restart mid-generation test');

    // 3. Kill Electron mid-stream
    console.log('Killing Electron mid-generation...');
    await browser.close(); // CDP disconnect
    await restartElectron();

    // 4. Connect to the new instance
    const { page: newPage, browser: newBrowser } = await getPage();
    await newPage.waitForLoadState('networkidle');
    await sleep(2000); // Allow the GUI to fully initialize + start recovery

    // 5. Session still exists after the restart
    const sessions = await getAllSessions(newPage);
    const sessionExists = sessions.some((s: any) => s.id === session.id);
    expect(sessionExists).toBe(true);

    // 6. RECOVERY PERSISTED THE MARKER: recoverInterruptedGenerations marks
    //    sessions whose last message is a bare user message with a system
    //    '⏹ Generation stopped' message — poll the DB for it.
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(newPage, session.id);
          return msgs.filter((m: any) => m.role === 'system' && typeof m.content === 'string' && m.content.includes('Generation stopped')).length;
        },
        { timeout: 20000 }
      )
      .toBe(1);

    const messages = await getMessages(newPage, session.id);
    expect(messages.length).toBe(2);
    expect(messages[messages.length - 1].role).toBe('system');
    expect(messages[messages.length - 1].content).toContain('Generation stopped');

    // 7. UI HALF: open the session — the marker renders and NO generation
    //    indicator is shown (the in-flight stream died with the process and
    //    nothing is generating on relaunch).
    await newPage.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, session.id);
    await sleep(1000);
    const bodyText = await newPage.evaluate(() => document.body.innerText);
    expect(bodyText).toContain('Generation stopped');
    expect(bodyText).not.toContain('Generating...');
    expect(bodyText).not.toContain('Thinking...');

    console.log('Restart test completed. Recovery marker persisted + rendered; session intact.');

    // Cleanup
    await deleteSession(newPage, session.id);
    await newBrowser.close();
  });

  // ── NEW: error attribution — dead endpoint (design §6.3) ─────────────────

  test('error attribution: dead endpoint → error attributed to correct session', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    const s1 = await createSession(page, 'IPC Error Attr 1');
    const s2 = await createSession(page, 'IPC Error Attr 2');

    // Phase 1 — DEAD endpoint, sent through the REAL chat store (design
    // §6.3 / W-2b). The store's stream request uses the settings store's
    // apiEndpoint (F-06), so this ALSO acts as the F-06 regression guard:
    // if ai:stream ignored the endpoint it is handed, it would hit the
    // hardcoded default (live) endpoint and would NOT fail here.
    await ensureSettings(page, DEAD_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, s1.id);
    await sleep(500);
    await page.evaluate((c: string) => {
      // Fire-and-forget: do NOT return the promise so evaluate resolves now.
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Error test 1');

    // s1: the error must be persisted to s1 as [Generation failed: …]
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(page, s1.id);
          return msgs.filter((m: any) => m.role === 'assistant' && typeof m.content === 'string' && m.content.startsWith('[Generation failed:')).length;
        },
        { timeout: 30000 }
      )
      .toBe(1);

    // s1: the user message is persisted alongside the error
    const s1Msgs = await getMessages(page, s1.id);
    expect(s1Msgs.some((m: any) => m.role === 'user' && m.content === 'Error test 1')).toBe(true);

    // Phase 2 — LIVE endpoint: the OTHER session must complete normally.
    // This discriminates attribution: the same store code path produces an
    // error for s1 (dead endpoint) and a full response for s2 (live
    // endpoint), so the outcome follows each session's own request rather
    // than any cross-attributed shared state.
    await ensureSettings(page, LM_STUDIO_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, s2.id);
    await sleep(500);
    await page.evaluate((c: string) => {
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Error test 2');

    // s2: a real assistant response (not an error line) is persisted
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(page, s2.id);
          return msgs.some((m: any) => m.role === 'assistant' && typeof m.content === 'string' && m.content.length > 0 && !m.content.startsWith('[Generation failed:'));
        },
        { timeout: 75000 }
      )
      .toBe(true);

    const s2Msgs = await getMessages(page, s2.id);
    expect(s2Msgs.some((m: any) => m.role === 'user' && m.content === 'Error test 2')).toBe(true);
    const s2Assistant = s2Msgs.find((m: any) => m.role === 'assistant');
    expect(s2Assistant.content.startsWith('[Generation failed:')).toBe(false);

    // s1 still holds exactly its own error — no cross-attribution, and no
    // spurious completion after the endpoint switched to live.
    const s1MsgsAfter = await getMessages(page, s1.id);
    const s1Assistants = s1MsgsAfter.filter((m: any) => m.role === 'assistant');
    expect(s1Assistants.length).toBe(1);
    expect(s1Assistants.every((m: any) => m.content.startsWith('[Generation failed:'))).toBe(true);

    console.log('Error attribution:', {
      s1: 'error persisted (dead endpoint)',
      s2: 'completed (live endpoint)',
    });

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);

    await browser.close();
  });

  // ── NEW: multi-message history payload over real IPC (new signature) ──────

  test('multi-message history payload over real IPC (new signature)', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    const session = await createSession(page, 'IPC Multi-Msg');

    // Persist a prior user turn + assistant response
    const u1 = 'Hello from the first turn';
    const a1 = 'This is the assistant response from turn one.';
    await page.evaluate(
      ({ sId, u1c, a1c }: { sId: string; u1c: string; a1c: string }) => {
        const electron = (window as any).electron;
        return Promise.all([
          electron.addMessage({ sessionId: sId, role: 'user', content: u1c }),
          electron.addMessage({ sessionId: sId, role: 'assistant', content: a1c }),
        ]);
      },
      { sId: session.id, u1c: u1, a1c: a1 },
    );

    // Stream a 4-message array: [system, u1, a1, u2]
    const u2 = 'And this is the second turn.';
    const result = await page.evaluate(
      async ({ sId, ep, mdl, sys, u1m, a1m, u2m }: { sId: string; ep: string; mdl: string; sys: string; u1m: string; a1m: string; u2m: string }) => {
        return new Promise<{ done: boolean; error: string | null; fullContent: string }>((resolve) => {
          const electron = (window as any).electron;
          let done = false;
          let error: string | null = null;
          let fullContent = '';

          const removeDone = electron.onStreamDone((data: { sessionId: string; content: string }) => {
            if (data.sessionId === sId) {
              done = true;
              fullContent = data.content;
            }
          });

          const removeError = electron.onStreamError((data: { sessionId: string; error: string }) => {
            if (data.sessionId === sId) {
              error = data.error;
              done = true;
            }
          });

          const messages = [
            { role: 'system', content: sys },
            { role: 'user', content: u1m },
            { role: 'assistant', content: a1m },
            { role: 'user', content: u2m },
          ];
          electron.streamMessage(sId, messages, ep, undefined, undefined, mdl);

          const startTime = Date.now();
          const interval = setInterval(() => {
            if (done || Date.now() - startTime > 30000) {
              clearInterval(interval);
              removeDone();
              removeError();
              resolve({ done, error, fullContent });
            }
          }, 100);
        });
      },
      {
        sId: session.id,
        ep: LM_STUDIO_ENDPOINT,
        mdl: activeModel,
        sys: 'You are a helpful assistant.',
        u1m: u1,
        a1m: a1,
        u2m: u2,
      },
    );

    expect(result.done).toBe(true);
    expect(result.error).toBeFalsy();
    expect(result.fullContent.length).toBeGreaterThan(0);

    console.log('Multi-message history payload:', {
      done: result.done,
      contentLength: result.fullContent.length,
    });

    await deleteSession(page, session.id);
    await browser.close();
  });

  // ── NEW: empty messages array propagates ai:stream-error ──────────────────

  test('empty messages array propagates ai:stream-error', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    const session = await createSession(page, 'IPC Empty Msgs');

    const result = await page.evaluate(
      async ({ sId, ep, mdl }: { sId: string; ep: string; mdl: string }) => {
        return new Promise<{ streamDone: boolean; error: string | null }>((resolve) => {
          const electron = (window as any).electron;
          let streamDone = false;
          let error: string | null = null;
          let settled = false;

          const removeDone = electron.onStreamDone((data: { sessionId: string; content: string }) => {
            if (data.sessionId === sId) {
              streamDone = true;
            }
          });

          const removeError = electron.onStreamError((data: { sessionId: string; error: string }) => {
            if (data.sessionId === sId) {
              error = data.error;
              settled = true;
            }
          });

          // 6 args: sessionId, messages, apiEndpoint, temperature, maxTokens, model
          electron.streamMessage(sId, [], ep, undefined, undefined, mdl);

          const startTime = Date.now();
          const interval = setInterval(() => {
            if (settled || Date.now() - startTime > 10000) {
              clearInterval(interval);
              removeDone();
              removeError();
              resolve({ streamDone, error });
            }
          }, 100);
        });
      },
      { sId: session.id, ep: LM_STUDIO_ENDPOINT, mdl: activeModel },
    );

    // The ai:stream-done event must NOT fire (only ai:stream-error)
    expect(result.streamDone).toBe(false);
    expect(result.error).toContain('Empty messages');

    console.log('Empty messages array:', { streamDone: result.streamDone, error: result.error });

    await deleteSession(page, session.id);
    await browser.close();
  });

  // ── NEW: connection gate — real IPC (endpoint settings visibility) ─────────

  test('connection gate: live backend → selector enabled + populated', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // Ensure the settings store points at the live endpoint
    await ensureSettings(page, LM_STUDIO_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    // The model selector combobox should be enabled (connected)
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 15000 });

    // The not-connected hint should NOT be visible
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);

    console.log('Connection gate: live backend → connected');
    await browser.close();
  });

  test('connection gate: dead endpoint → not-connected hint visible, selector disabled', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // Point the settings store at a dead endpoint
    await ensureSettings(page, DEAD_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    // The not-connected hint should be visible
    const hint = page.getByText('Not connected to the AI backend');
    await expect(hint).toBeVisible({ timeout: 15000 });

    // Open Settings + Retry buttons visible
    await expect(page.getByText('Open Settings')).toBeVisible();
    await expect(page.getByText('Retry')).toBeVisible();

    // The model selector (combobox) should be disabled
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeDisabled();

    console.log('Connection gate: dead endpoint → not connected');
    await browser.close();
  });

  test('connection gate: retry after endpoint restored → selector transitions to connected', async () => {
    if (!lmStudioAvailable) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // Start with a dead endpoint
    await ensureSettings(page, DEAD_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    // Wait for the not-connected state
    await expect(page.getByText('Not connected to the AI backend')).toBeVisible({ timeout: 15000 });

    // Restore the live endpoint in localStorage
    await ensureSettings(page, LM_STUDIO_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    // After reload with the live endpoint, the initial check should connect
    const combobox = page.getByRole('combobox');
    await expect(combobox).toBeEnabled({ timeout: 15000 });

    // Hint should be gone
    await expect(page.getByText('Not connected to the AI backend')).toHaveCount(0);

    console.log('Connection gate: retry after endpoint restored → connected');
    await browser.close();
  });

  // ── NEW: per-request model (stream-done payload → DB row → rendered header) ──
  test('per-request model: stream-done carries the served model, header shows it', async () => {
    if (!lmStudioAvailable || !activeModel) {
      test.skip();
    }
    const { page, browser } = await getPage();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    // Wire the store-driven path to the active backend + its model (persist-
    // then-reload — the app reads settings once at mount).
    await ensureSettings(page, LM_STUDIO_ENDPOINT, activeModel);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(3000);

    const session = await createSession(page, 'E2E Model Header Test');
    expect(session.id).toBeTruthy();

    // Raw IPC create happened after the mount-time loadSessions — refresh the
    // session store's in-memory list, then switch the UI to the new session.
    await page.evaluate(async () => {
      await (window as any)._lrdChatSessionStore.getState().loadSessions();
    });
    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, session.id);
    await sleep(500);

    // Full store-driven send — the assistant bubble renders in the chat window.
    await page.evaluate((c: string) => {
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Model header probe');

    // Wait for the assistant response to persist (stream done + post-path write).
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(page, session.id);
          return msgs.filter((m: any) => m.role === 'assistant' && typeof m.content === 'string' && !m.content.startsWith('[Generation failed:')).length;
        },
        { timeout: 90000 }
      )
      .toBe(1);

    // The per-request model was persisted on the assistant row — the main
    // process captured it from the SSE stream (echoed model, or the requested
    // one when the backend omits it). Either way: the live model.
    const persisted = await getMessages(page, session.id);
    const assistant = persisted.find((m: any) => m.role === 'assistant');
    expect(assistant.model).toBe(activeModel);

    // And the rendered header shows it (first match — the model selector may
    // also display the configured model).
    await expect(page.getByText(activeModel).first()).toBeVisible({ timeout: 5000 });

    console.log('Per-request model:', { model: assistant.model });
    await deleteSession(page, session.id);
    await browser.close();
  });
});

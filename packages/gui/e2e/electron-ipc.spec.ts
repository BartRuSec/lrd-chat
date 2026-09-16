import { test, expect } from '@playwright/test';
import {
  CANNED_RESPONSE,
  DEFAULT_ENDPOINT,
  DEAD_ENDPOINT,
  MOCK_ELECTRON_SCRIPT,
} from './helpers/mock-electron';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Electron IPC bridge — full user flow (mock profile).
 *
 * Drives the REAL renderer code (chatStore / sessionStore / settingsStore)
 * against the shared deterministic window.electron mock
 * (e2e/helpers/mock-electron.ts): no Electron, no backend, no CDP. Every
 * stream yields the same canned response, so all assertions are exact and
 * the suite is fully offline.
 *
 * The former live-process scenario (kill mid-generation + restart) is
 * intentionally NOT recreated: startup recovery is GUI-side
 * (recoverInterruptedGenerations, unit-tested) and the mock profile has no
 * main process to kill.
 */
test.describe('Electron IPC Bridge — Full User Flow (mock)', () => {
  // ── Helpers ──────────────────────────────────────────────────────────────

  // Helper: persist a valid apiEndpoint + selectedModel (zustand persist
  // shape: { state: { apiEndpoint, ... }, version: 0 }) so store-driven sends
  // use them after reload.
  async function ensureSettings(page: any, apiEndpoint: string, selectedModel: string = '') {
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
        if (!electron) return { session: null, error: 'electron not available' };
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

  // Helper: stream message and wait for response — all in one page.evaluate.
  // Must be a single evaluate call because listeners must be set up BEFORE
  // the message is sent.
  async function streamAndWaitForResponse(
    page: any,
    sessionId: string,
    content: string,
    temperature?: number,
    maxTokens?: number,
    model: string = '',
    apiEndpoint: string = DEFAULT_ENDPOINT,
    timeout: number = 10000,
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
      { sId: sessionId, c: content, temp: temperature, mt: maxTokens, mdl: model, ep: apiEndpoint, t: timeout },
    );
  }

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(MOCK_ELECTRON_SCRIPT);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await sleep(1000);
  });

  // ── Tests ─────────────────────────────────────────────────────────────────

  test('full flow: create chat → send message → receive response → delete chat', async ({ page }) => {
    const session = await createSession(page, 'E2E Full Flow Test');
    expect(session.id).toBeTruthy();

    const sessions = await getAllSessions(page);
    expect(sessions.length).toBeGreaterThan(0);
    const foundSession = sessions.find((s: any) => s.id === session.id);
    expect(foundSession).toBeTruthy();
    expect(foundSession.name).toBe('E2E Full Flow Test');

    const testContent = 'Hello from E2E IPC test!';
    const streamResult = await streamAndWaitForResponse(page, session.id, testContent);

    expect(streamResult.done).toBe(true);
    expect(streamResult.error).toBeFalsy();
    expect(streamResult.chunks.length).toBeGreaterThan(0);
    // Deterministic canned response — exact content assertion.
    expect(streamResult.fullContent).toBe(CANNED_RESPONSE);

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
    }, { id: crypto.randomUUID(), sId: session.id, c: CANNED_RESPONSE });
    expect(assistantMsg).toBeTruthy();
    expect(assistantMsg.role).toBe('assistant');

    await deleteSession(page, session.id);

    const sessionsAfterDelete = await getAllSessions(page);
    const stillExists = sessionsAfterDelete.some((s: any) => s.id === session.id);
    expect(stillExists).toBe(false);
  });

  test('full flow: create multiple chats, send messages, delete one', async ({ page }) => {
    const session1 = await createSession(page, 'E2E Chat 1');
    const session2 = await createSession(page, 'E2E Chat 2');
    const session3 = await createSession(page, 'E2E Chat 3');

    const sessions = await getAllSessions(page);
    expect(sessions.length).toBeGreaterThanOrEqual(3);

    const stream1 = await streamAndWaitForResponse(page, session1.id, 'Message to chat 1');
    expect(stream1.done).toBe(true);
    expect(stream1.fullContent).toBe(CANNED_RESPONSE);

    const stream2 = await streamAndWaitForResponse(page, session2.id, 'Message to chat 2');
    expect(stream2.done).toBe(true);
    expect(stream2.fullContent).toBe(CANNED_RESPONSE);

    await deleteSession(page, session2.id);

    const sessionsAfterDelete = await getAllSessions(page);
    const session2StillExists = sessionsAfterDelete.some((s: any) => s.id === session2.id);
    expect(session2StillExists).toBe(false);
    const session1StillExists = sessionsAfterDelete.some((s: any) => s.id === session1.id);
    expect(session1StillExists).toBe(true);
    const session3StillExists = sessionsAfterDelete.some((s: any) => s.id === session3.id);
    expect(session3StillExists).toBe(true);

    await deleteSession(page, session1.id);
    await deleteSession(page, session3.id);
  });

  test('full flow: error handling — invalid session ID', async ({ page }) => {
    const messages = await getMessages(page, 'non-existent-session-id');
    expect(Array.isArray(messages)).toBe(true);
    expect(messages.length).toBe(0);

    // Deleting a non-existent session resolves gracefully (no-op).
    const result = await page.evaluate(async () => {
      try {
        const electron = (window as any).electron;
        await electron.deleteSession('non-existent-session-id');
        return { success: true, error: null };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });
    expect(result.success).toBe(true);
  });

  test('full lifecycle: create → message → recover → delete', async ({ page }) => {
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
    const streamResult = await streamAndWaitForResponse(page, session.id, testContent);
    expect(streamResult.done).toBe(true);
    expect(streamResult.fullContent).toBe(CANNED_RESPONSE);

    const userMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'user', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: testContent });
    expect(userMsg.role).toBe('user');

    const assistantMsg = await page.evaluate(async ({ id, sId, c }: { id: string; sId: string; c: string }) => {
      const electron = (window as any).electron;
      return electron.addMessage({ id, sessionId: sId, role: 'assistant', content: c, createdAt: Date.now() });
    }, { id: crypto.randomUUID(), sId: session.id, c: CANNED_RESPONSE });
    expect(assistantMsg.role).toBe('assistant');

    const messages = await getMessages(page, session.id);
    expect(messages.length).toBe(2);

    await deleteSession(page, session.id);
    sessions = await getAllSessions(page);
    expect(sessions.length).toBe(0);
  });

  // ── Truly concurrent sessions ─────────────────────────────────────────────
  // All 3 streamMessage calls fire in a SINGLE page.evaluate without awaiting
  // between them — the streams are genuinely concurrent in the (mock) main
  // process, and the mock records the peak in-flight count for an exact
  // assertion.

  test('three truly-concurrent streams (single evaluate, no awaits between)', async ({ page }) => {
    const s1 = await createSession(page, 'Mock IPC Concurrent 1');
    const s2 = await createSession(page, 'Mock IPC Concurrent 2');
    const s3 = await createSession(page, 'Mock IPC Concurrent 3');

    const [r1, r2, r3] = await page.evaluate(
      async ({ s1: id1, s2: id2, s3: id3, ep, t }: { s1: string; s2: string; s3: string; ep: string; t: number }) => {
        const electron = (window as any).electron;

        function collectStream(sessionId: string, content: string) {
          return new Promise<{ chunks: string[]; done: boolean; error: string | null; fullContent: string }>((resolve) => {
            const chunks: string[] = [];
            let done = false;
            let error: string | null = null;

            const removeChunk = electron.onStreamChunk((d: { sessionId: string; chunk: string }) => {
              if (d.sessionId === sessionId) chunks.push(d.chunk);
            });
            const removeDone = electron.onStreamDone((d: { sessionId: string }) => {
              if (d.sessionId === sessionId) done = true;
            });
            const removeError = electron.onStreamError((d: { sessionId: string; error: string }) => {
              if (d.sessionId === sessionId) { error = d.error; done = true; }
            });

            // Fire the stream (listeners already set up)
            electron.streamMessage(sessionId, [{ role: 'user', content }], ep, undefined, undefined, '');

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

        // Fire all 3 concurrently — no awaits between.
        const p1 = collectStream(id1, 'Concurrent probe 1');
        const p2 = collectStream(id2, 'Concurrent probe 2');
        const p3 = collectStream(id3, 'Concurrent probe 3');
        return Promise.all([p1, p2, p3]);
      },
      { s1: s1.id, s2: s2.id, s3: s3.id, ep: DEFAULT_ENDPOINT, t: 15000 },
    );

    expect(r1.done && r2.done && r3.done).toBe(true);
    expect(r1.error && r2.error && r3.error).toBeFalsy();
    // Canned response is identical for all three — assert the full text.
    expect(r1.fullContent).toBe(CANNED_RESPONSE);
    expect(r2.fullContent).toBe(CANNED_RESPONSE);
    expect(r3.fullContent).toBe(CANNED_RESPONSE);

    // Exact concurrency proof: the mock records the peak in-flight count.
    const maxConcurrent = await page.evaluate(() => (window as any).electron.__maxConcurrentStreams);
    expect(maxConcurrent).toBe(3);

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);
    await deleteSession(page, s3.id);
  });

  // ── Per-session abort ─────────────────────────────────────────────────────

  test('per-session abort: abort one stream, other completes', async ({ page }) => {
    // Wire the store-driven path to the in-mock backend endpoint (persist-
    // then-reload — the app reads settings once at mount).
    await ensureSettings(page, DEFAULT_ENDPOINT, '');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

    const s1 = await createSession(page, 'IPC Abort Test 1');
    const s2 = await createSession(page, 'IPC Abort Test 2');

    // Raw IPC create happened after the mount-time loadSessions — refresh the
    // session store's in-memory list so store-driven sends are accepted.
    await page.evaluate(async () => {
      await (window as any)._lrdChatSessionStore.getState().loadSessions();
    });

    // Raw IPC observation registered BEFORE the store fires anything —
    // captures the actual chunk/done/error events emitted by the mock.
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
    }, 'Explain in two or three sentences how a database index speeds up query lookups.');

    // Switch to s2 and send — s1 becomes a background generation.
    await page.evaluate((id: string) => {
      (window as any)._lrdChatSessionStore.getState().switchSession(id);
    }, s2.id);
    await sleep(500);
    await page.evaluate((c: string) => {
      (window as any)._lrdChatStore.getState().sendMessage(c);
    }, 'Let me complete fully');

    // Wait until s1 has actually started producing content, so the abort has
    // partial content to persist.
    await expect
      .poll(
        async () => {
          const obs = await page.evaluate(() => (window as any).__ipcObservation);
          return obs.chunkChars[s1.id] || 0;
        },
        { timeout: 10000 },
      )
      .toBeGreaterThan(0);

    // Abort s1 through the REAL chat store — exercises BOTH halves: the IPC
    // abort (only s1's stream stops) and the GUI marker (the store persists
    // partial content + '⏹ Generation stopped' for s1).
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
        { timeout: 10000 },
      )
      .toBe(1);

    // s1: the PARTIAL content was persisted as an assistant message — a
    // strict, non-empty prefix of the canned response (never the full text).
    const s1Msgs = await getMessages(page, s1.id);
    const s1Assistant = s1Msgs.find((m: any) => m.role === 'assistant');
    expect(s1Assistant).toBeTruthy();
    expect(s1Assistant.content.length).toBeGreaterThan(0);
    expect(s1Assistant.content.length).toBeLessThan(CANNED_RESPONSE.length);

    // s2: its stream must run to completion — exactly ONE stream-done event
    // for s2.
    await expect
      .poll(
        async () => {
          const obs = await page.evaluate(() => (window as any).__ipcObservation);
          return obs.done.filter((id: string) => id === s2.id).length;
        },
        { timeout: 10000 },
      )
      .toBe(1);

    // s2: the FULL canned response was persisted (not an error line).
    const s2Msgs = await getMessages(page, s2.id);
    const s2Assistant = s2Msgs.find((m: any) => m.role === 'assistant');
    expect(s2Assistant).toBeTruthy();
    expect(s2Assistant.content).toBe(CANNED_RESPONSE);

    // The aborted stream must NOT have emitted a stream-done, and no stream
    // errors occurred.
    const obs = await page.evaluate(() => (window as any).__ipcObservation);
    expect(obs.done.filter((id: string) => id === s1.id).length).toBe(0);
    expect(obs.error.length).toBe(0);

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);
  });

  // ── Error attribution — dead endpoint ─────────────────────────────────────

  test('error attribution: dead endpoint → error attributed to correct session', async ({ page }) => {
    const s1 = await createSession(page, 'IPC Error Attr 1');
    const s2 = await createSession(page, 'IPC Error Attr 2');

    // Phase 1 — DEAD endpoint, sent through the REAL chat store. The store's
    // stream request uses the settings store's apiEndpoint, so this also acts
    // as the F-06 regression guard: if streamMessage ignored the endpoint it
    // is handed, it would hit the healthy default and would NOT fail here.
    await ensureSettings(page, DEAD_ENDPOINT, '');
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
        { timeout: 10000 },
      )
      .toBe(1);

    // s1: the user message is persisted alongside the error
    const s1Msgs = await getMessages(page, s1.id);
    expect(s1Msgs.some((m: any) => m.role === 'user' && m.content === 'Error test 1')).toBe(true);

    // Phase 2 — healthy endpoint: the OTHER session must complete normally.
    // This discriminates attribution: the same store code path produces an
    // error for s1 (dead endpoint) and a full response for s2 (healthy
    // endpoint), so the outcome follows each session's own request.
    await ensureSettings(page, DEFAULT_ENDPOINT, '');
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

    // s2: the full canned response (not an error line) is persisted
    await expect
      .poll(
        async () => {
          const msgs = await getMessages(page, s2.id);
          return msgs.some((m: any) => m.role === 'assistant' && typeof m.content === 'string' && m.content.length > 0 && !m.content.startsWith('[Generation failed:'));
        },
        { timeout: 10000 },
      )
      .toBe(true);

    const s2Msgs = await getMessages(page, s2.id);
    expect(s2Msgs.some((m: any) => m.role === 'user' && m.content === 'Error test 2')).toBe(true);
    const s2Assistant = s2Msgs.find((m: any) => m.role === 'assistant');
    expect(s2Assistant.content).toBe(CANNED_RESPONSE);

    // s1 still holds exactly its own error — no cross-attribution, and no
    // spurious completion after the endpoint switched to healthy.
    const s1MsgsAfter = await getMessages(page, s1.id);
    const s1Assistants = s1MsgsAfter.filter((m: any) => m.role === 'assistant');
    expect(s1Assistants.length).toBe(1);
    expect(s1Assistants.every((m: any) => m.content.startsWith('[Generation failed:'))).toBe(true);

    await deleteSession(page, s1.id);
    await deleteSession(page, s2.id);
  });

  // ── Multi-message history payload (new signature) ─────────────────────────

  test('multi-message history payload (new signature)', async ({ page }) => {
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
            if (done || Date.now() - startTime > 15000) {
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
        ep: DEFAULT_ENDPOINT,
        mdl: '',
        sys: 'You are a helpful assistant.',
        u1m: u1,
        a1m: a1,
        u2m: u2,
      },
    );

    expect(result.done).toBe(true);
    expect(result.error).toBeFalsy();
    expect(result.fullContent).toBe(CANNED_RESPONSE);

    await deleteSession(page, session.id);
  });

  // ── Empty messages array propagates ai:stream-error ───────────────────────

  test('empty messages array propagates ai:stream-error', async ({ page }) => {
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
      { sId: session.id, ep: DEFAULT_ENDPOINT, mdl: '' },
    );

    // The ai:stream-done event must NOT fire (only ai:stream-error)
    expect(result.streamDone).toBe(false);
    expect(result.error).toContain('Empty messages');

    await deleteSession(page, session.id);
  });

  // ── Per-request model (stream-done payload → DB row → rendered header) ────

  test('per-request model: stream-done carries the served model, header shows it', async ({ page }) => {
    // Scoped to THIS test only: wrap onStreamDone so done payloads carry a
    // per-request model (mirrors the main-process ai:stream-done payload).
    // The shared mock omits it by default.
    await page.addInitScript({
      content: `
        const _mock = window.electron;
        const _origOnStreamDone = _mock.onStreamDone;
        _mock.onStreamDone = (cb) =>
          _origOnStreamDone.call(_mock, (d) => cb({ ...d, model: 'mock-model' }));
      `,
    });

    await ensureSettings(page, DEFAULT_ENDPOINT, '');
    await page.reload();
    await page.waitForLoadState('networkidle');
    await sleep(2000);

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
        { timeout: 15000 },
      )
      .toBe(1);

    // The per-request model was persisted on the assistant row (captured from
    // the stream-done payload), and the full canned text was persisted too.
    const persisted = await getMessages(page, session.id);
    const assistant = persisted.find((m: any) => m.role === 'assistant');
    expect(assistant.model).toBe('mock-model');
    expect(assistant.content).toBe(CANNED_RESPONSE);

    // And the rendered header shows it (first match — the model selector may
    // also display the configured model).
    await expect(page.getByText('mock-model').first()).toBeVisible({ timeout: 5000 });

    await deleteSession(page, session.id);
  });
});

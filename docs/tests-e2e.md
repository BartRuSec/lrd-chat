# Testing Electron with CDP

## Overview

Chrome DevTools Protocol (CDP) allows programmatic communication with Electron's Chromium browser. This enables automated testing and debugging without manual UI interaction.

## Prerequisites

1. **Launch Electron with debug port**:
   ```bash
   npx electron out/main/main.js --remote-debugging-port=9222
   ```
   Or via `dev.mjs` script — it passes `--remote-debugging-port=9222` automatically.

2. **Required npm packages**:
   ```bash
   npm install ws
   ```

## CDP Architecture

```
┌─────────────────────────────────────────────────────┐
│                    Your Script                       │
│  (Node.js with ws package)                          │
├─────────────────────────────────────────────────────┤
│  HTTP  → GET /json/list         → List pages        │
│  WS    → ws://.../page/XXX      → CDP commands      │
├─────────────────────────────────────────────────────┤
│  Electron (port 9222)                                 │
│  ┌───────────────────────────────────────────────┐  │
│  │  BrowserWindow (http://localhost:5173/)       │  │
│  │  ┌─────────────────────────────────────────┐  │  │
│  │  │  Renderer Process (React App)           │  │  │
│  │  │  window.electron ← preload              │  │  │
│  │  └─────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────┘
```

## Step 1: Connect to Electron

### List Available Pages

```javascript
const http = require('http');

http.get('http://localhost:9222/json/list', (res) => {
  let data = '';
  res.on('data', (chunk) => data += chunk);
  res.on('end', () => {
    const pages = JSON.parse(data);
    pages.forEach((p) => {
      console.log(`${p.type}: ${p.url}`);
      console.log(`  ws: ${p.webSocketDebuggerUrl}`);
    });
  });
});
```

### Find the App Page

```javascript
const appPage = pages.find(p => p.url.startsWith('http://localhost'));
// Or find by title:
const appPage = pages.find(p => p.title.includes('LRD Chat'));
```

### Connect via WebSocket

```javascript
const WebSocket = require('ws');
const ws = new WebSocket(appPage.webSocketDebuggerUrl);

ws.on('open', () => {
  console.log('Connected to Electron page');
});
```

## Step 2: Execute JavaScript in Renderer

### Evaluate Expression

```javascript
function evalOnPage(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: {
          expression,
          returnByValue: true,   // Return primitive values directly
          awaitPromise: false,   // Don't wait for promise resolution
        }
      }));
    });
    
    ws.on('message', (msg) => {
      const result = JSON.parse(msg);
      if (result.id === id) {
        ws.close();
        if (result.result?.subtype === 'error') {
          resolve({ error: result.result.description });
        } else {
          resolve(result.result?.result ?? null);
        }
      }
    });
    
    ws.on('error', reject);
    setTimeout(() => { reject(new Error('timeout')); ws.close(); }, 5000);
  });
}

// Usage:
const result = await evalOnPage(ws, 'typeof window.electron');
console.log(result); // { type: 'string', value: 'object' }
```

### Evaluate with Promise Resolution

```javascript
// For async code (awaitPromise: true):
const result = await evalOnPage(ws, `
  (async () => {
    try {
      const session = await window.electron.createSession('test', '');
      return JSON.stringify({ ok: true, id: session.id });
    } catch(e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  })()
`, { awaitPromise: true });

// Result is a string — parse it:
const data = JSON.parse(result.value || result);
```

## Step 3: Common CDP Methods

### Runtime.evaluate

Execute JavaScript in the renderer process.

```javascript
// Simple value
ws.send(JSON.stringify({
  id: 1,
  method: 'Runtime.evaluate',
  params: {
    expression: 'document.title',
    returnByValue: true,
  }
}));

// Async with await
ws.send(JSON.stringify({
  id: 2,
  method: 'Runtime.evaluate',
  params: {
    expression: '(async () => { return await window.electron.getAllSessions(); })()',
    awaitPromise: true,
    returnByValue: true,
  }
}));
```

### Runtime.enable

Enable console API calls (optional, for logging):

```javascript
ws.send(JSON.stringify({
  id: 1,
  method: 'Runtime.enable'
}));

ws.on('message', (msg) => {
  const result = JSON.parse(msg);
  if (result.method === 'Runtime.consoleAPICalled') {
    const args = result.params.args || [];
    const text = args.map(a => a.value).join(' ');
    console.log('[BROWSER]', text);
  }
});
```

### Page.enable

Enable page lifecycle events (optional):

```javascript
ws.send(JSON.stringify({
  id: 1,
  method: 'Page.enable'
}));

ws.on('message', (msg) => {
  const result = JSON.parse(msg);
  if (result.method === 'Page.loadEventFired') {
    console.log('Page loaded');
  }
});
```

## Step 4: Testing Patterns

### Check window.electron Exists

```javascript
const electronType = await evalOnPage(ws, 'typeof window.electron');
if (electronType?.value === 'undefined') {
  console.error('FAIL: window.electron is undefined');
  process.exit(1);
}
console.log('PASS: window.electron is', electronType.value);
```

### Test IPC invoke (createSession)

```javascript
const result = await evalOnPage(ws, `
  (async () => {
    try {
      const session = await window.electron.createSession('test-' + Date.now(), '');
      return JSON.stringify({ ok: true, id: session.id });
    } catch(e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  })()
`, { awaitPromise: true });

const data = JSON.parse(result.value || result);
console.log('createSession:', data);
```

### Test IPC send + events (streaming)

```javascript
const result = await evalOnPage(ws, `
  (async () => {
    const sessions = await window.electron.getAllSessions();
    const sid = sessions[0].id;
    const settings = JSON.parse(localStorage.getItem('lrd-chat-settings') || '{}');
    const apiEndpoint = settings.state?.apiEndpoint || 'http://mac-studio:1234/v1';
    
    let chunks = [];
    let done = false;
    let error = null;
    
    const c1 = window.electron.onStreamChunk((data) => {
      chunks.push(data.chunk);
    });
    const c2 = window.electron.onStreamDone(() => { done = true; });
    const c3 = window.electron.onStreamError((data) => { error = data.error; done = true; });
    
    window.electron.streamMessage(sid, 'Hello', apiEndpoint, 'Be helpful.');
    
    // Wait for done
    await new Promise(r => {
      const check = setInterval(() => { if (done) { clearInterval(check); r(); } }, 100);
    });
    
    c1(); c2(); c3();
    
    return JSON.stringify({
      ok: !error,
      chunks: chunks.length,
      error: error,
      text: chunks.join('').substring(0, 200)
    });
  })()
`, { awaitPromise: true });
```

### Test Multiple Operations Sequentially

```javascript
// Step 1: Create session
const createResult = await evalOnPage(ws, `
  (async () => {
    const session = await window.electron.createSession('test', '');
    return JSON.stringify({ id: session.id });
  })()
`, { awaitPromise: true });
const { id } = JSON.parse(createResult.value);

// Step 2: Use the session
const messagesResult = await evalOnPage(ws, `
  (async () => {
    const msgs = await window.electron.getMessages('${id}');
    return JSON.stringify({ count: msgs.length });
  })()
`, { awaitPromise: true });
```

## Step 5: Utility Functions

### Wait for Page to Load

```javascript
async function waitForPageReady(ws, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const ready = await evalOnPage(ws, 'document.readyState');
    if (ready?.value === 'complete') return true;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('Page did not load in time');
}
```

### Retry Helper

```javascript
async function retry(fn, maxAttempts = 3, delay = 1000) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === maxAttempts - 1) throw e;
      await new Promise(r => setTimeout(r, delay));
    }
  }
}
```

### Get WebSocket URL with Retry

```javascript
async function getWsUrl(maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const pages = await getPages();
      if (pages.length > 0) return pages;
    } catch (e) { /* wait */ }
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('Electron not ready after ' + maxAttempts + 's');
}

function getPages() {
  return new Promise((resolve, reject) => {
    http.get('http://localhost:9222/json/list', (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}
```

## Complete Example

```javascript
const http = require('http');
const WebSocket = require('ws');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function getPages() {
  return new Promise((resolve, reject) => {
    http.get('http://localhost:9222/json/list', (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

async function evalOnPage(wsUrl, expr, opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const id = 1;
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: {
          expression: expr,
          returnByValue: true,
          awaitPromise: opts.awaitPromise || false,
        }
      }));
    });
    ws.on('message', (msg) => {
      const result = JSON.parse(msg);
      if (result.id === id) {
        ws.close();
        resolve(result.result?.result ?? null);
      }
    });
    ws.on('error', reject);
    setTimeout(() => { reject(new Error('timeout')); ws.close(); }, 5000);
  });
}

async function main() {
  // 1. Wait for Electron
  let pages;
  for (let i = 0; i < 30; i++) {
    try {
      pages = await getPages();
      if (pages.length > 0) break;
    } catch (e) { /* wait */ }
    await sleep(1000);
  }
  
  // 2. Find app page
  const appPage = pages.find(p => p.url.startsWith('http://localhost'));
  const ws = new WebSocket(appPage.webSocketDebuggerUrl);
  
  // 3. Wait for page load
  await sleep(3000);
  
  // 4. Test window.electron
  const electronType = await evalOnPage(ws, 'typeof window.electron');
  console.log('window.electron:', electronType?.value);
  
  // 5. Test createSession
  const createResult = await evalOnPage(ws, `
    (async () => {
      const s = await window.electron.createSession('test', '');
      return JSON.stringify({ id: s.id });
    })()
  `, { awaitPromise: true });
  console.log('createSession:', JSON.parse(createResult.value || createResult));
  
  ws.close();
}

main().catch(console.error);
```

## Common Issues

### "No browser tabs found"

Electron hasn't opened a window yet. Wait longer or check if Electron started:
```bash
lsof -i :9222  # Should show Electron listening
```

### "Connection refused"

CDP port is not enabled. Launch Electron with:
```bash
npx electron out/main/main.js --remote-debugging-port=9222
```

### "WebSocket closed prematurely"

The page may have navigated or crashed. Re-fetch pages and reconnect:
```javascript
const pages = await getPages();
const newWs = new WebSocket(pages[0].webSocketDebuggerUrl);
```

### Result is `{ type: 'object', subtype: 'error' }`

The expression threw an error. Check `description`:
```javascript
if (result.result?.subtype === 'error') {
  console.error('Error:', result.result.description);
}
```

### Async code returns undefined

Use `awaitPromise: true` for async expressions:
```javascript
await evalOnPage(ws, '(async () => { return await someAsync(); })()', {
  awaitPromise: true
});
```

### Streaming events not received

The `onStreamChunk`/`onStreamDone` callbacks run in the renderer context. If using CDP's `Runtime.evaluate`, the callbacks execute but you cannot observe side effects directly. Instead, collect results inside the evaluated function:

```javascript
// ✅ Good — collect inside the function
window.electron.onStreamChunk((data) => { chunks.push(data.chunk); });
window.electron.streamMessage(sid, 'Hello');
await new Promise(r => { const c = setInterval(() => { if (done) { clearInterval(c); r(); } }, 100); });
return JSON.stringify({ chunks: chunks.length });

// ❌ Bad — try to observe outside
window.electron.onStreamChunk((data) => { console.log(data); }); // Can't see this from CDP
```

## File References

- `check-electron.cjs` — Minimal CDP connection example
- `dev.mjs` — Dev script with `--remote-debugging-port=9222`
- `packages/gui/e2e/electron-ipc.spec.ts` — Playwright E2E with CDP
- `packages/gui/src/test/setup.ts` — Test setup for unit tests

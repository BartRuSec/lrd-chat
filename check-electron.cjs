const http = require('http');
const WebSocket = require('ws');

http.get('http://localhost:9222/json', (res) => {
  let data = '';
  res.on('data', (chunk) => data += chunk);
  res.on('end', () => {
    const tabs = JSON.parse(data);
    if (tabs.length > 0) {
      const wsUrl = tabs[0].webSocketDebuggerUrl;
      console.log('WebSocket URL:', wsUrl);
      const ws = new WebSocket(wsUrl);
      ws.on('open', () => {
        ws.send(JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression: 'typeof window.electron' }
        }));
      });
      ws.on('message', (msg) => {
        const result = JSON.parse(msg);
        console.log('window.electron type:', result.result?.result);
        ws.close();
        process.exit(0);
      });
      ws.on('error', (err) => {
        console.error('WebSocket error:', err.message);
        process.exit(1);
      });
    } else {
      console.log('No browser tabs found');
      process.exit(1);
    }
  });
}).on('error', (err) => {
  console.error('HTTP error:', err.message);
  process.exit(1);
});

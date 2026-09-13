#!/usr/bin/env node
import { spawn } from 'child_process';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Start Vite dev server for GUI
const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: resolve(__dirname, 'packages/gui'),
  stdio: 'inherit',
  env: { ...process.env, BROWSER: 'none' }
});

// Wait for Vite to be ready, then launch Electron
await new Promise(resolve => setTimeout(resolve, 3000));

// Launch Electron with built main process
const electron = spawn('npx', ['electron', 'out/main/main.js', '--remote-debugging-port=9222'], {
  cwd: __dirname,
  stdio: 'inherit',
  env: { ...process.env }
});

// Handle cleanup
process.on('SIGINT', () => {
  vite.kill('SIGINT');
  electron.kill('SIGINT');
  process.exit(0);
});

electron.on('close', (code) => {
  vite.kill('SIGINT');
  process.exit(code);
});

vite.on('close', (code) => {
  electron.kill('SIGINT');
  process.exit(code);
});

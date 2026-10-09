#!/usr/bin/env node
import { spawn, execSync } from 'child_process';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const rootDir = resolve(__dirname, '..');

// Rebuild main/preload (and renderer, unused here) so Electron never launches
// against a stale dist/ left over from a previous build.
execSync('npx electron-vite build', { cwd: rootDir, stdio: 'inherit' });

// Start Vite dev server for GUI
const vite = spawn('npx', ['vite', '--port', '5173'], {
  cwd: resolve(rootDir, 'packages/gui'),
  stdio: 'inherit',
  env: { ...process.env, BROWSER: 'none' }
});

// Wait for Vite to be ready, then launch Electron
await new Promise(resolve => setTimeout(resolve, 3000));

// Launch Electron via the project root (reads package.json's "main" field,
// same as a packaged app) rather than pointing at dist/main/main.js directly
// — passing a bare script path skips package.json resolution entirely, so
// app.getName()/app.getPath('userData') would fall back to the Electron
// default ("Electron") instead of this app's productName.
const electron = spawn('npx', ['electron', '.', '--remote-debugging-port=9222'], {
  cwd: rootDir,
  stdio: 'inherit',
  // NODE_ENV=development is the app's "dev" signal — the logger's debug level
  // and its readable console transport (see packages/electron/src/logging/)
  // are on only in dev and must not leak into packaged builds.
  env: { ...process.env, NODE_ENV: 'development' }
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

import Database from 'better-sqlite3';
import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { initSchema } from './migrate.js';

export { initSchema };

/**
 * `app.getPath('userData')` resolves natively per platform (Windows
 * `%APPDATA%\<app name>`, macOS `~/Library/Application Support/<app name>`,
 * Linux `~/.config/<app name>`) and already includes the app-name segment —
 * no manual path.join with a hardcoded name needed. `packages/electron/package.json`
 * carries `productName` so this resolves to the same folder in dev and in a
 * packaged (DMG/installer) build.
 */
export function getDbDir(): string {
  return app.getPath('userData');
}

export function getDbPath(): string {
  return path.join(getDbDir(), 'lrd-chat.db');
}

let db: Database.Database | null = null;
let activeDbPath: string | null = null;

/**
 * Test seam — redirect the singleton to an alternate file BEFORE the first
 * `getDb()` call (unit tests run against a temp file, never the user DB).
 */
export function setDbPathForTests(p: string): void {
  if (db) throw new Error('setDbPathForTests must be called before the first getDb()');
  activeDbPath = p;
}

export function getDb(): Database.Database {
  if (!db) {
    const dbPath = activeDbPath ?? getDbPath();
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema(db);
  }
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

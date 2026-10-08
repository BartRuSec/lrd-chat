import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

/**
 * Mock-parity guard (F1.1): the e2e mock (`packages/gui/e2e/helpers/
 * mock-electron.ts`) must implement every method on the preload's
 * `lrdChatApi` (`window.electron`), the renderer's ONLY bridge to the
 * backend. Adding a preload method without a matching mock entry would blow
 * up every e2e scene that touches it with a silent "not a function" — this
 * test makes that a hard `pnpm test` failure instead.
 *
 * The mock is deliberately a SUPERSET of the preload: it also carries private
 * scene state (`_sessions`, `__models`, …), scene hooks, and a couple of
 * legacy helpers the preload no longer exposes. So the guard is one-way —
 * every preload key must be present in the mock, not the reverse.
 *
 * Both key sets are read straight from the source files (no module import —
 * the preload imports `electron`, which is unavailable in a node test). The
 * objects are plain literals whose keys sit at the first nesting level, so
 * after stripping comments and string literals the keys are the identifiers
 * on a 2-space-indented line followed by `:` or `(`.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const PRELOAD_SOURCE = fs.readFileSync(path.resolve(here, 'ipc.preload.ts'), 'utf8');
const MOCK_FILE = fs.readFileSync(path.resolve(here, '../../../gui/e2e/helpers/mock-electron.ts'), 'utf8');

/** Remove comments and string/template literals so any braces inside them
 * can't confuse the brace matcher below. Identifiers (the object keys) are
 * left untouched. */
const stripCode = (source: string): string => {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
};

/** The top-level property/method names of the object literal opened right
 * after `openMarker` in `stripped` (the text is already comment/string-free). */
const topLevelObjectKeys = (stripped: string, openMarker: RegExp): string[] => {
  const start = stripped.search(openMarker);
  if (start === -1) throw new Error(`object marker not found: ${openMarker}`);
  const open = stripped.indexOf('{', start);
  let depth = 0;
  let close = -1;
  for (let i = open; i < stripped.length; i++) {
    if (stripped[i] === '{') depth++;
    else if (stripped[i] === '}') {
      depth--;
      if (depth === 0) { close = i; break; }
    }
  }
  if (close === -1) throw new Error('unbalanced braces in object literal');
  const body = stripped.slice(open, close + 1);
  const keys: string[] = [];
  for (const line of body.split('\n')) {
    const m = /^  ([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*[:\(]/.exec(line);
    if (m) keys.push(m[1]);
  }
  return keys;
};

/** Extract the backtick-delimited string assigned to a declaration, honoring
 * `\` escapes (so a later edit that adds escaped backticks still works). */
const templateLiteralOf = (source: string, decl: RegExp): string => {
  const m = decl.exec(source);
  if (!m) throw new Error(`declaration not found: ${decl}`);
  const open = source.indexOf('`', m.index + m[0].length);
  if (open === -1) throw new Error('opening backtick not found');
  let i = open + 1;
  while (i < source.length) {
    if (source[i] === '\\') { i += 2; continue; }
    if (source[i] === '`') return source.slice(open + 1, i);
    i++;
  }
  throw new Error('closing backtick not found');
};

describe('preload ↔ e2e mock API parity', () => {
  const preloadKeys = topLevelObjectKeys(stripCode(PRELOAD_SOURCE), /const lrdChatApi = \{/);
  const mockScript = templateLiteralOf(MOCK_FILE, /export const MOCK_ELECTRON_SCRIPT\s*=\s*/);
  const mockKeys = topLevelObjectKeys(stripCode(mockScript), /window\.electron = \{/);

  it('parses a plausible number of methods from both sources', () => {
    // Guards against the extractor silently regressing to zero keys, which
    // would make the subset check below pass vacuously.
    expect(preloadKeys.length).toBeGreaterThan(40);
    expect(mockKeys.length).toBeGreaterThan(40);
  });

  it('implements every window.electron (preload) method', () => {
    const missing = preloadKeys.filter((k) => !mockKeys.includes(k));
    if (missing.length > 0) {
      expect.fail(
        'The e2e mock (packages/gui/e2e/helpers/mock-electron.ts) must implement every ' +
          `window.electron method. Missing: ${missing.join(', ')}. Add a minimal mock entry for each.`,
      );
    }
    expect(missing).toEqual([]);
  });
});
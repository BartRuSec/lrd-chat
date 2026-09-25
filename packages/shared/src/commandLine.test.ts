import { describe, it, expect } from 'vitest';
import { parseCommandLine, formatCommandLine } from './commandLine.js';

describe('parseCommandLine', () => {
  it('splits a simple command into executable + args', () => {
    expect(parseCommandLine('node server.js')).toEqual(['node', 'server.js']);
  });

  it('keeps a double-quoted argument with spaces as one token', () => {
    expect(parseCommandLine('node server.js --msg "hello world"')).toEqual([
      'node',
      'server.js',
      '--msg',
      'hello world',
    ]);
  });

  it('keeps a single-quoted argument with spaces as one token', () => {
    expect(parseCommandLine(`node server.js --msg 'hello world'`)).toEqual([
      'node',
      'server.js',
      '--msg',
      'hello world',
    ]);
  });

  it('handles mixed quotes and bare tokens', () => {
    expect(parseCommandLine(`echo "a b" c 'd e' f`)).toEqual(['echo', 'a b', 'c', 'd e', 'f']);
  });

  it('returns [] for an empty string', () => {
    expect(parseCommandLine('')).toEqual([]);
  });

  it('returns [] for whitespace-only input', () => {
    expect(parseCommandLine('   \t  ')).toEqual([]);
  });

  it('collapses multiple consecutive spaces into a single split', () => {
    expect(parseCommandLine('node    server.js   --flag')).toEqual(['node', 'server.js', '--flag']);
  });

  it('unescapes a quoted character inside double quotes', () => {
    expect(parseCommandLine('say "hi \\"there\\""')).toEqual(['say', 'hi "there"']);
    expect(parseCommandLine('path "C:\\\\temp"')).toEqual(['path', 'C:\\temp']);
  });

  it('escapes characters outside quotes', () => {
    expect(parseCommandLine('echo a\\ b c')).toEqual(['echo', 'a b', 'c']);
  });
});

describe('formatCommandLine', () => {
  it('joins a command with plain args using spaces', () => {
    expect(formatCommandLine('node', ['server.js', '--flag'])).toBe('node server.js --flag');
  });

  it('returns the bare command when there are no args', () => {
    expect(formatCommandLine('node')).toBe('node');
    expect(formatCommandLine('node', [])).toBe('node');
  });

  it('returns an empty string for an empty command with no args', () => {
    expect(formatCommandLine('', [])).toBe('');
    expect(formatCommandLine('')).toBe('');
  });

  it('quotes an arg containing whitespace', () => {
    expect(formatCommandLine('node', ['--msg', 'hello world'])).toBe('node --msg "hello world"');
  });

  it('escapes an embedded double quote and backslash', () => {
    expect(formatCommandLine('say', ['hi "there"'])).toBe('say "hi \\"there\\""');
    expect(formatCommandLine('path', ['C:\\temp'])).toBe('path "C:\\\\temp"');
  });

  it('quotes an empty-string arg so it round-trips as a distinct token', () => {
    expect(formatCommandLine('node', ['a', '', 'b'])).toBe('node a "" b');
  });

  it('round-trips through parseCommandLine for representative fixtures', () => {
    const fixtures: Array<[string, string[]]> = [
      ['node', ['server.js', '--flag']],
      ['node', ['--msg', 'hello world']],
      ['say', ['hi "there"']],
      ['path', ['C:\\temp']],
      ['npx', ['-y', '@klodr/gmail-mcp']],
      ['node', []],
    ];
    for (const [command, args] of fixtures) {
      expect(parseCommandLine(formatCommandLine(command, args))).toEqual([command, ...args]);
    }
  });
});

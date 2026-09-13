import { describe, it, expect } from 'vitest';
import { parseCommandLine } from './parseCommandLine.js';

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

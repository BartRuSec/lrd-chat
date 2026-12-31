import { describe, it, expect } from 'vitest';
import { parseExpression } from './secretExpression.js';

describe('parseExpression', () => {
  it('parses ${env:NAME}', () => {
    expect(parseExpression('${env:OPENAI_API_KEY}')).toEqual({ kind: 'env', name: 'OPENAI_API_KEY' });
  });

  it('parses absolute, ~ and spaced file paths', () => {
    expect(parseExpression('${file:/etc/keys/openai}')).toEqual({ kind: 'file', path: '/etc/keys/openai' });
    expect(parseExpression('${file:~/.keys/openai}')).toEqual({ kind: 'file', path: '~/.keys/openai' });
    expect(parseExpression('${file:/Users/me/My Keys/key.txt}')).toEqual({ kind: 'file', path: '/Users/me/My Keys/key.txt' });
  });

  it('rejects empty names and paths', () => {
    expect(parseExpression('${env:}')).toHaveProperty('error');
    expect(parseExpression('${file:}')).toHaveProperty('error');
    expect(parseExpression('${env:   }')).toHaveProperty('error');
  });

  it('rejects anything that is not the whole value — no literal fallback, no interpolation', () => {
    for (const bad of ['sk-abc', '', 'Bearer ${env:X}', 'x${env:X}y', '${other:X}', '${env:X', 'env:X']) {
      expect(parseExpression(bad)).toHaveProperty('error');
    }
  });

  it('tolerates surrounding whitespace around a valid expression', () => {
    expect(parseExpression('  ${env:X}  ')).toEqual({ kind: 'env', name: 'X' });
  });
});

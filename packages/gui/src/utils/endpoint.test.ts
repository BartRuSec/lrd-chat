import { describe, it, expect } from 'vitest';
import {
  isValidUrlFormat,
  normalizeEndpoint,
  formatEndpointError,
} from './endpoint';
import type { EndpointErrorKind } from '../types';

describe('isValidUrlFormat', () => {
  it('returns true for a valid http URL', () => {
    expect(isValidUrlFormat('http://localhost:8000/v1')).toBe(true);
  });

  it('returns true for a valid https URL', () => {
    expect(isValidUrlFormat('https://api.example.com/v1')).toBe(true);
  });

  it('returns false for an empty string', () => {
    expect(isValidUrlFormat('')).toBe(false);
  });

  it('returns false for missing scheme/host', () => {
    expect(isValidUrlFormat('localhost:8000/v1')).toBe(false);
  });

  it('returns false for a non-http scheme (ftp)', () => {
    expect(isValidUrlFormat('ftp://example.com/v1')).toBe(false);
  });

  it('returns false for a bare file path', () => {
    expect(isValidUrlFormat('/usr/local/bin')).toBe(false);
  });

  it('returns false for garbage', () => {
    expect(isValidUrlFormat('not a url')).toBe(false);
  });
});

describe('normalizeEndpoint', () => {
  it('strips a single trailing slash', () => {
    expect(normalizeEndpoint('http://localhost:8000/v1/')).toBe('http://localhost:8000/v1');
  });

  it('strips multiple trailing slashes', () => {
    expect(normalizeEndpoint('http://localhost:8000/v1///')).toBe('http://localhost:8000/v1');
  });

  it('preserves an endpoint without a trailing slash', () => {
    expect(normalizeEndpoint('http://localhost:8000/v1')).toBe('http://localhost:8000/v1');
  });

  it('returns an empty string for empty/undefined input', () => {
    expect(normalizeEndpoint('')).toBe('');
    expect(normalizeEndpoint(undefined as unknown as string)).toBe('');
  });
});

describe('formatEndpointError', () => {
  const kinds: EndpointErrorKind[] = [
    'invalid-url',
    'unreachable',
    'not-compatible',
    'auth-required',
    'unknown',
  ];

  it('maps every errorKind to a distinct, non-empty message', () => {
    const messages = kinds.map((kind) => formatEndpointError(kind));
    messages.forEach((m) => expect(typeof m).toBe('string'));
    expect(new Set(messages).size).toBe(kinds.length);
  });

  it('maps invalid-url to a friendly hint', () => {
    expect(formatEndpointError('invalid-url')).toContain('http');
  });

  it('never embeds an API key / bearer placeholder (credential safety)', () => {
    const key = 'super-secret-token-123';
    kinds.forEach((kind) => {
      const msg = formatEndpointError(kind);
      expect(msg).not.toContain(key);
      expect(msg.toLowerCase()).not.toContain('secret');
      expect(msg).not.toContain('${');
      expect(msg).not.toContain('Bearer ');
    });
  });
});

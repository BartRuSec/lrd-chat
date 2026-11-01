import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPinningFetch } from './mcp.tls.js';

// Throwaway self-signed P-256 cert for CN=localhost (test fixture only).
const KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNojJcG9Fyo2B0V2n
F0NbRb2ohPwYF5SZYb4893lhJYihRANCAAQqzfEWCcP34nI2o+b7kqSeali1ouXr
k0WjUpRDu+QW6PdEcYOeTBQ49E+/LCZ59DMGFfaHLGKo8ztYtr6lQTtn
-----END PRIVATE KEY-----`;
const CERT = `-----BEGIN CERTIFICATE-----
MIIBXjCCAQSgAwIBAgIUFmAJ8+sXvstryV1GAufRdUngDb0wCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTEwMTExNTMwNloYDzIxMjYxMDA4
MTE1MzA2WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAQqzfEWCcP34nI2o+b7kqSeali1ouXrk0WjUpRDu+QW6PdEcYOeTBQ4
9E+/LCZ59DMGFfaHLGKo8ztYtr6lQTtnozIwMDAdBgNVHQ4EFgQURravql7qij3P
rgVtmRNc4/vF+tIwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiAS
6H6gI9tBG8VCGjpgzE0Eb8eICxY0tR5kVn7m1J0jvQIhAPgb4AnwDripbK8V9oHq
njaRUOXHJJnsvJG2EyGw0eL4
-----END CERTIFICATE-----`;

let server: https.Server;
let url: string;

beforeAll(async () => {
  server = https.createServer({ key: KEY, cert: CERT }, (_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('createPinningFetch', () => {
  it('trusts the first key (no pin) and reports it without flagging a change', async () => {
    const pinning = createPinningFetch(undefined);
    const res = await pinning.fetch(url);
    expect(await res.text()).toBe('ok');
    expect(pinning.presented()).toMatch(/^[0-9a-f]{64}$/);
    expect(pinning.change()).toBeUndefined();
    await pinning.close();
  });

  it('accepts a matching pin', async () => {
    const first = createPinningFetch(undefined);
    await first.fetch(url);
    const pin = first.presented();
    await first.close();

    const second = createPinningFetch(pin);
    expect((await second.fetch(url)).status).toBe(200);
    expect(second.change()).toBeUndefined();
    await second.close();
  });

  it('rejects a different key and records the change', async () => {
    const other = 'a'.repeat(64);
    const pinning = createPinningFetch(other);
    await expect(pinning.fetch(url)).rejects.toThrow();
    expect(pinning.change()).toEqual({ pinned: other, presented: pinning.presented() });
    await pinning.close();
  });
});

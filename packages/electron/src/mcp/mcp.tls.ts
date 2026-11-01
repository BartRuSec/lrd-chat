import { X509Certificate, createHash } from 'node:crypto';
import type { PeerCertificate, TLSSocket } from 'node:tls';
import { Agent, buildConnector, fetch as undiciFetch } from 'undici';

/**
 * Public-key pinning for http MCP servers with `tlsTrust: 'pinned'`
 * (self-signed servers such as the Obsidian Local REST API). CA validation is
 * skipped; instead the leaf certificate's public key (SPKI) hash is compared
 * with the stored pin. SPKI rather than the whole certificate, so a renewal
 * that reuses the key does not prompt. First use is trusted: with no stored
 * pin the presented key is only RECORDED here — the manager persists it once
 * the MCP handshake succeeded.
 */

/** A pinned server presented a different key than the stored pin. */
export interface CertChange {
  pinned: string;
  presented: string;
}

export interface PinningFetch {
  fetch: typeof fetch;
  /** The key hash most recently presented by the server (undefined before any TLS handshake). */
  presented: () => string | undefined;
  /** Set when the presented key differed from the pin. */
  change: () => CertChange | undefined;
  close: () => Promise<void>;
}

/** SHA-256 (lowercase hex) of the certificate's DER-encoded SubjectPublicKeyInfo. */
export const spkiSha256 = (cert: Pick<PeerCertificate, 'raw'>): string => {
  const spki = new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(spki).digest('hex');
};

/**
 * A `fetch` for the MCP SDK's http transport that trusts exactly one public
 * key. `pinned` undefined → trust on first use (the first key is recorded
 * via `presented()`, never rejected).
 */
export const createPinningFetch = (pinned: string | undefined): PinningFetch => {
  let presented: string | undefined;
  let change: CertChange | undefined;
  // `checkServerIdentity` is NOT usable for this: Node skips it once chain
  // validation has already failed (always the case for a self-signed cert).
  // So the key is checked on the connected socket instead, right after the
  // TLS handshake and before any request bytes are written.
  const connector = buildConnector({ rejectUnauthorized: false });
  const agent = new Agent({
    connect: (options, callback) => {
      connector(options, (error, socket) => {
        if (error || !socket) return callback(error, null);
        if (typeof (socket as TLSSocket).getPeerCertificate !== 'function') return callback(null, socket);
        presented = spkiSha256((socket as TLSSocket).getPeerCertificate());
        if (pinned && presented !== pinned) {
          change = { pinned, presented };
          socket.destroy();
          return callback(new Error('Server certificate key differs from the pinned key'), null);
        }
        return callback(null, socket);
      });
    },
  });
  return {
    fetch: ((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) =>
      undiciFetch(input, { ...init, dispatcher: agent })) as unknown as typeof fetch,
    presented: () => presented,
    change: () => change,
    close: () => agent.close(),
  };
};

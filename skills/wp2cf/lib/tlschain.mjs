// Some WordPress hosts send only the leaf certificate and omit the intermediate(s). Browsers and curl follow the
// certificate's AIA "CA Issuers" URL to fetch the missing one; Node does not, so every request fails with
// UNABLE_TO_VERIFY_LEAF_SIGNATURE ("fetch failed"). This repairs the chain the same way a browser does.
// Only NON-self-signed certificates are added: they still have to chain up to a root already trusted by Node,
// so this never adds a trust anchor and never disables verification.
import tls from 'node:tls';
import { X509Certificate } from 'node:crypto';

export const CHAIN_ERRORS = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);
const MAX_DEPTH = 5;
const done = new Map(); // host:port -> Promise<number> (certificates added)

export const chainErrorCode = (e) => [e?.code, e?.cause?.code].find((c) => CHAIN_ERRORS.has(c));

export function aiaIssuerUrl(cert) {
  const m = /CA Issuers - URI:(\S+)/.exec(cert.infoAccess || '');
  return m ? m[1] : null;
}

function peerLeaf(host, port) {
  return new Promise((resolve, reject) => {
    // verification is off ONLY to read the certificate the server presents; nothing is requested over this socket
    const s = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 15000 }, () => {
      const raw = s.getPeerCertificate().raw;
      s.destroy();
      raw ? resolve(new X509Certificate(raw)) : reject(new Error('no peer certificate'));
    });
    s.on('error', reject);
    s.on('timeout', () => { s.destroy(); reject(new Error('TLS timeout')); });
  });
}

/** Fetches the missing intermediates of host:port and adds them to Node's default CA list. Returns how many were added. */
export function repairChain(host, port = 443, { fetchBytes = defaultFetch } = {}) {
  const key = `${host}:${port}`;
  if (!done.has(key)) done.set(key, (async () => {
    if (typeof tls.setDefaultCACertificates !== 'function') throw new Error('Node 22.19+ needed to repair the certificate chain; or set NODE_EXTRA_CA_CERTS to the missing intermediate');
    const added = [];
    let cert = await peerLeaf(host, port);
    for (let i = 0; i < MAX_DEPTH; i++) {
      const url = aiaIssuerUrl(cert);
      if (!url) break;
      let issuer;
      try { issuer = new X509Certificate(await fetchBytes(url)); } catch { break; }
      if (issuer.checkIssued(issuer)) break; // self-signed root: never add a trust anchor from the network
      added.push(issuer.toString());
      cert = issuer;
    }
    if (added.length) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...added]);
    return added.length;
  })());
  return done.get(key);
}

async function defaultFetch(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

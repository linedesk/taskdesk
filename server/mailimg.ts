// Remote images of mail in the Inbox load through Taskdesk, like Gmail's image proxy (docs/inbox.md, "Reading mail"):
// the sender never sees the person's address, browser, cookies or when they look at it again (the browser caches
// the proxied image); only that the mail was opened once, by this server. Tracking pixels are dropped before that
// (web/MailBody.tsx).
//
// Only addresses found in a mail the person opened are fetched: the mail route signs each one for that person
// (`imageLinks`), and `/mailimg/<sig>/<address>` serves only a valid signature (an open proxy on the person's
// Taskdesk address would let any website make this server fetch for it). The fetch reaches only public internet
// addresses (never this server, its network or the tailnet, also not through a redirect or a DNS answer), takes
// only raster images (no SVG: it could run script when opened on its own) up to MAX_BYTES, and sends no cookie and
// no referrer.
import crypto from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { internalAddress } from './email.ts';

export const MAIL_IMG = '/mailimg/';
export const MAX_BYTES = 8 * 1024 * 1024;
const MAX_LINKS = 300;
const MAX_REDIRECTS = 4;
const TIMEOUT = 12_000;
const PORTS = new Set(['', '80', '443', '8080', '8443']);
const TYPES = /^image\/(png|jpe?g|pjpeg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/;

// A new key per start: links of an older start simply load no more (the thread view reads the mail again).
const KEY = crypto.randomBytes(32);
const sig = (person: string | null, address: string) => crypto.createHmac('sha256', KEY).update(`${person ?? ''}\n${address}`).digest('base64url').slice(0, 27);

/** The proxied address of one image for this person. */
export function imagePath(person: string | null, address: string): string {
  return `${MAIL_IMG}${sig(person, address)}/${Buffer.from(address, 'utf8').toString('base64url')}`;
}

/** The address a path stands for, when its signature is this person's; else null. */
export function checkPath(person: string | null, path: string): string | null {
  const m = /^\/mailimg\/([\w-]{27})\/([\w-]+)$/.exec(path);
  if (!m) return null;
  let address: string;
  try {
    address = Buffer.from(m[2], 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const want = Buffer.from(sig(person, address));
  const got = Buffer.from(m[1]);
  return got.length === want.length && crypto.timingSafeEqual(got, want) ? address : null;
}

/** internalAddress, plus IPv6 forms that can carry an internal IPv4 address (mapped, NAT64, 6to4, compatible). */
export function blocked(ip: string): boolean {
  const x = ip.toLowerCase();
  return internalAddress(ip) || (net.isIPv6(x) && (x.startsWith('::') || x.startsWith('64:ff9b:') || x.startsWith('2002:')));
}

const ENTITIES: Record<string, string> = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#38': '&', '#x26': '&', '#39': "'", '#34': '"' };
const unentity = (s: string) => s.replace(/&(amp|quot|apos|lt|gt|#38|#x26|#39|#34);/gi, (_, e: string) => ENTITIES[e.toLowerCase()] ?? _);

/** Every http(s) image address in a mail's HTML (src, srcset, background, CSS url()), as the page's DOM reads it
 *  (entities decoded), each with its signed path. Pure but for the key; tested. */
export function imageLinks(person: string | null, html: string): Record<string, string> {
  const found = new Set<string>();
  const add = (raw: string) => {
    const a = unentity(raw.trim());
    if (/^https?:\/\//i.test(a) && a.length <= 4000) found.add(a);
  };
  for (const m of html.matchAll(/\b(?:src|background|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) add(m[1] ?? m[2] ?? m[3] ?? '');
  for (const m of html.matchAll(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) for (const part of (m[1] ?? m[2] ?? '').split(',')) add(part.trim().split(/\s+/)[0] ?? '');
  for (const m of html.matchAll(/url\(\s*(?:&quot;|["'])?\s*(https?:[^)"'\s]+?)\s*(?:&quot;|["'])?\s*\)/gi)) add(m[1]);
  const out: Record<string, string> = {};
  for (const a of [...found].slice(0, MAX_LINKS)) out[a] = imagePath(person, a);
  return out;
}

/** Whether an address may be fetched: http(s), a usual port, no user info, and a host that is not an internal address. */
export function fetchable(address: string): URL | null {
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || !PORTS.has(u.port)) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && blocked(host)) return null;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.ts\.net)$/i.test(host)) return null;
  return u;
}

/** DNS for the fetch itself: every answer is checked, and the connection goes to a checked address (no rebinding). */
const safeLookup: net.LookupFunction = (host, opts, cb) => {
  dns.lookup(host, { all: true }, (err, all) => {
    if (err) return (cb as (e: Error) => void)(err);
    if (!all.length || all.some((a) => blocked(a.address))) return (cb as (e: Error) => void)(Object.assign(new Error('internal address'), { code: 'EINTERNAL' }));
    if ((opts as dns.LookupOptions).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, all);
    cb(null, all[0].address, all[0].family);
  });
};

type Got = { status: number; type: string; body: Buffer } | { status: number; error: string };

/** Fetches one image (redirects checked again each), at most MAX_BYTES. */
export async function fetchImage(address: string, hops = 0): Promise<Got> {
  const u = fetchable(address);
  if (!u) return { status: 403, error: 'not a public address' };
  return new Promise<Got>((resolve) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(
      u,
      {
        lookup: safeLookup,
        timeout: TIMEOUT,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; TaskdeskImageProxy/1.0)', accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8', 'accept-encoding': 'identity' },
      },
      (r: IncomingMessage) => {
        const code = r.statusCode ?? 0;
        if (code >= 300 && code < 400 && r.headers.location) {
          r.resume();
          if (hops >= MAX_REDIRECTS) return resolve({ status: 502, error: 'too many redirects' });
          let next: string;
          try {
            next = new URL(r.headers.location, u).toString();
          } catch {
            return resolve({ status: 502, error: 'bad redirect' });
          }
          return void fetchImage(next, hops + 1).then(resolve);
        }
        const type = String(r.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (code !== 200 || !TYPES.test(type)) {
          r.resume();
          return resolve({ status: code === 200 ? 415 : 502, error: `not an image (${code} ${type || 'no type'})` });
        }
        if (Number(r.headers['content-length'] ?? 0) > MAX_BYTES) {
          r.destroy();
          return resolve({ status: 413, error: 'too big' });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        r.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            r.destroy();
            resolve({ status: 413, error: 'too big' });
          } else chunks.push(c);
        });
        r.on('end', () => resolve({ status: 200, type, body: Buffer.concat(chunks) }));
        r.on('error', () => resolve({ status: 502, error: 'read failed' }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e: Error & { code?: string }) => resolve({ status: e.code === 'EINTERNAL' ? 403 : 502, error: e.code === 'EINTERNAL' ? 'not a public address' : 'fetch failed' }));
  });
}

/** GET /mailimg/<sig>/<address>: the image, or an empty answer with a status (the mail shows a gap, never an error page). */
export async function serveMailImage(person: string | null, req: IncomingMessage, res: ServerResponse, path: string, fetcher = fetchImage) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
  const address = checkPath(person, path);
  if (!address) return void res.writeHead(403).end();
  const got = await fetcher(address);
  if (!('body' in got)) return void res.writeHead(got.status, { 'cache-control': 'private, max-age=600' }).end();
  res.writeHead(200, {
    'content-type': got.type,
    'content-length': got.body.length,
    'cache-control': 'private, max-age=86400',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'referrer-policy': 'no-referrer',
  });
  res.end(req.method === 'HEAD' ? undefined : got.body);
}

// The server's own sign-in address (server/signinreturn.ts): its settings, the redirect choice, the certificate (read,
// renewed, expired), and the listener's allowlist over real HTTPS with a self-signed certificate.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

process.env.TASKDESK_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'td-signinret-'));
process.env.TASKDESK_MOBILE = '0';
const S = await import('./signinreturn.ts');
const { rememberSignin } = await import('./oauthcallback.ts');
const { pickRedirect } = await import('./routes/connectors.ts');
const { openRouterLogin } = await import('./openrouterlogin.ts');

const HOST = 'signin.example.com';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-signin-cert-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A self-signed certificate and key in one PEM file, like Headscale's autocert file. */
function makeCert(name: string, host = HOST): { file: string; cert: string } {
  const k = path.join(dir, `${name}.key`);
  const c = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', k, '-out', c, '-days', '2', '-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`], { stdio: 'ignore' });
  const file = path.join(dir, `${name}.pem`);
  const cert = fs.readFileSync(c, 'utf8');
  fs.writeFileSync(file, fs.readFileSync(k, 'utf8') + cert);
  return { file, cert };
}

test('settings: only a server with the Taskdesk network and a port mesh.sh set', () => {
  const env = { TASKDESK_MESH_CONTROL: `https://${HOST}`, TASKDESK_SIGNIN_PORT: '8444' };
  assert.deepEqual(S.signinConfig(env, true).config, { host: HOST, port: 8444, addr: '0.0.0.0', cert: S.DEFAULT_SIGNIN_CERT });
  assert.deepEqual(S.signinConfig({ ...env, TASKDESK_SIGNIN_ADDR: '192.0.2.10', TASKDESK_SIGNIN_CERT: '/tmp/x.pem' }, true).config, { host: HOST, port: 8444, addr: '192.0.2.10', cert: '/tmp/x.pem' });
  assert.deepEqual(S.signinConfig(env, false), { config: null, problem: null });
  assert.deepEqual(S.signinConfig({ TASKDESK_SIGNIN_PORT: '8444' }, true), { config: null, problem: null });
  assert.deepEqual(S.signinConfig({ ...env, TASKDESK_MESH_CONTROL: `http://${HOST}` }, true), { config: null, problem: null });
  assert.match(S.signinConfig({ TASKDESK_MESH_CONTROL: `https://${HOST}` }, true).problem ?? '', /run sudo scripts\/server\/mesh\.sh/);
  assert.match(S.signinConfig({ ...env, TASKDESK_SIGNIN_PORT: 'off' }, true).problem ?? '', /is off/);
  for (const bad of ['443', '80', '5270', '5272', '70000', 'x', '8444x']) {
    const r = S.signinConfig({ ...env, TASKDESK_SIGNIN_PORT: bad }, true);
    assert.equal(r.config, null, bad);
    assert.match(r.problem ?? '', /TASKDESK_SIGNIN_PORT/, bad);
  }
  assert.match(S.signinConfig({ ...env, TASKDESK_SIGNIN_ADDR: 'example.com' }, true).problem ?? '', /TASKDESK_SIGNIN_ADDR/);
});

test('redirect: the own sign-in address always, then the public name, then the desktop app, else why not', () => {
  const own = { host: HOST, port: 8444 };
  const loop = 'http://127.0.0.1:53999/oauth/cb';
  assert.deepEqual(pickRedirect({ own, host: null, asked: loop, problem: null }, 'td-alice', 'notion'), { redirect: `https://${HOST}:8444/oauth/cb/td-alice/notion`, loopback: false });
  assert.deepEqual(pickRedirect({ own: null, host: 'td.example.com', asked: loop, problem: null }, 'td-alice', 'notion'), { redirect: 'https://td.example.com/oauth/cb/td-alice/notion', loopback: false });
  assert.deepEqual(pickRedirect({ own: null, host: null, asked: loop, problem: null }, 'td-alice', 'notion'), { redirect: loop, loopback: true });
  const none = pickRedirect({ own: null, host: null, asked: undefined, problem: 'The server\'s own sign-in address is not listening: no certificate.' }, 'td-alice', 'notion');
  assert.ok('error' in none);
  assert.match(none.error, /not listening: no certificate/);
  assert.match(none.error, /sign in from the desktop app/);
  assert.deepEqual(pickRedirect({ own, host: null, asked: null, problem: null }, 'td-alice', '../x'), { error: 'No such connector.' });
});

test('certificate: read for its name, refused when missing, wrong, unusable or expired', () => {
  const { file } = makeCert('read');
  const ok = S.readCert(file, HOST);
  assert.ok(!('problem' in ok));
  assert.ok(ok.validTo > Date.now());
  const p = (r: ReturnType<typeof S.readCert>) => ('problem' in r ? r.problem : '');
  assert.match(p(S.readCert(path.join(dir, 'none.pem'), HOST)), /no certificate at/);
  assert.match(p(S.readCert(file, 'other.example.com')), /not for other\.example\.com/);
  assert.match(p(S.readCert(file, HOST, Date.now() + 5 * 86400_000)), /expired/);
  const junk = path.join(dir, 'junk.pem');
  fs.writeFileSync(junk, 'not a certificate');
  assert.match(p(S.readCert(junk, HOST)), /no private key and certificate/);
  // A key that does not belong to the certificate.
  const other = makeCert('other');
  const mixed = path.join(dir, 'mixed.pem');
  fs.writeFileSync(mixed, fs.readFileSync(path.join(dir, 'other.key'), 'utf8') + fs.readFileSync(path.join(dir, 'read.crt'), 'utf8'));
  assert.ok(other.file);
  assert.match(p(S.readCert(mixed, HOST)), /not a usable certificate/);
});

test('rate limit: per address and window', () => {
  const r = new S.RateLimit(3, 1000);
  assert.deepEqual([1, 2, 3, 4].map(() => r.hit('192.0.2.1', 0)), [true, true, true, false]);
  assert.equal(r.hit('192.0.2.2', 0), true);
  assert.equal(r.hit('192.0.2.1', 1000), true);
});

type Got = { status: number; headers: http.IncomingHttpHeaders; body: string; fingerprint?: string };
function get(port: number, pathname: string, opts: { ca?: string; host?: string; headers?: Record<string, string>; method?: string; body?: string } = {}): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', port, path: pathname, method: opts.method ?? 'GET', servername: HOST, ca: opts.ca, agent: false, headers: { host: opts.host ?? `${HOST}:8444`, ...opts.headers } },
      (res) => {
        const fingerprint = (res.socket as import('node:tls').TLSSocket).getPeerCertificate().fingerprint256;
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body, fingerprint }));
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

test('listener: only the sign-in returns, each checked; everything else 404', async () => {
  const { file, cert } = makeCert('live');
  const finished: string[] = [];
  let appReturn: string | null = null;
  S.setSigninIo({
    getPerson: async (id) => (id === 'td-alice' ? { id } : null),
    loginFinish: async (_p, c, u) => {
      finished.push(`${c} ${u}`);
      return { ok: true };
    },
    afterLogin: () => {},
    appReturn: async () => appReturn,
    googleOwner: async (t) => (t === 'good' ? { person: 'td-alice', connector: 'gmail' } : null),
    googleRoute: async (_p, res, _u, own) => {
      res.writeHead(200, { ...own.head, 'content-type': 'text/html' });
      res.end(`wait ${own.nonce}`);
    },
    openRouterFinish: async (person) => [200, `OpenRouter is connected for ${person}.`],
    resultPage: async (c, ok) => `<title>${ok ? 'Signed in to' : 'failed'} ${c}</title>`,
  });
  const l = S.signinListener({ host: HOST, port: 0, addr: '127.0.0.1', cert: file }, () => {});
  await l.tick();
  const port = l.port();
  assert.ok(port, String(l.problem()));
  try {
    const g = (p: string, o: Parameters<typeof get>[2] = {}) => get(port, p, { ca: cert, ...o });
    for (const p of ['/', '/api/tasks', '/api/logins', '/index.html', '/oauth', '/oauth/google', '/mcp/x', '/p/abc/']) {
      const r = await g(p);
      assert.equal(r.status, 404, p);
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.match(String(r.headers['content-security-policy']), /default-src 'none'/);
    }
    // Not this name, not a GET, a body, a long address.
    assert.equal((await g('/oauth/cb/td-alice/notion?code=a&state=s', { host: 'evil.example.com' })).status, 404);
    assert.equal((await g('/oauth/cb/td-alice/notion?code=a&state=s', { method: 'POST', body: '' })).status, 404);
    assert.equal((await g('/oauth/cb/td-alice/notion?code=a&state=s', { method: 'POST', body: 'x=1', headers: { 'content-type': 'text/plain' } })).status, 413);
    assert.equal((await g(`/oauth/cb/td-alice/notion?code=${'a'.repeat(9000)}&state=s`)).status, 414);
    // Unknown state, someone else's, an identity header does not help.
    assert.equal((await g('/oauth/cb/td-alice/notion?code=a&state=nope', { headers: { 'tailscale-user-login': 'td-alice@example.com' } })).status, 403);
    rememberSignin('https://provider.example.com/authorize?state=s-bob', 'td-bob', 'notion');
    assert.equal((await g('/oauth/cb/td-alice/notion?code=a&state=s-bob')).status, 403);
    assert.equal((await g('/oauth/cb/td-alice/notion?state=s-x')).status, 400);
    assert.deepEqual(finished, []);
    // The answer to a sign-in started for that person and connector: finished once, a page that says so.
    rememberSignin('https://provider.example.com/authorize?state=s1', 'td-alice', 'notion');
    const ok = await g('/oauth/cb/td-alice/notion?code=abc&state=s1');
    assert.equal(ok.status, 200);
    assert.match(ok.body, /Signed in to notion/);
    assert.match(String(ok.headers['content-security-policy']), /^default-src 'none'/);
    assert.equal(ok.headers['referrer-policy'], 'no-referrer');
    assert.deepEqual(finished, [`notion https://${HOST}/oauth/cb/td-alice/notion?code=abc&state=s1`]);
    assert.equal((await g('/oauth/cb/td-alice/notion?code=abc&state=s1')).status, 403, 'single use');
    // Started in the phone app: back into it. Started on the web app at a public name: back there.
    rememberSignin('https://provider.example.com/authorize?state=s2', 'td-alice', 'linear');
    appReturn = 'taskdesk://logins';
    const app = await g('/oauth/cb/td-alice/linear?code=abc&state=s2');
    assert.equal(app.status, 302);
    assert.equal(app.headers.location, 'taskdesk://logins?connectorLogin=linear&ok=1');
    appReturn = null;
    rememberSignin('https://provider.example.com/authorize?state=s3', 'td-alice', 'linear');
    S.markWebReturn('td-alice', 'linear', 'td.example.com');
    const web = await g('/oauth/cb/td-alice/linear?code=abc&state=s3');
    assert.equal(web.status, 302);
    assert.equal(web.headers.location, 'https://td.example.com/?connectorLogin=linear&ok=1');
    // Google's sign-in again: only with its ticket, for its connector; its script runs only with the nonce.
    assert.equal((await g('/oauth/google/gmail?t=bad')).status, 403);
    assert.equal((await g('/oauth/google/drive?t=good')).status, 403);
    const gp = await g('/oauth/google/gmail?t=good');
    assert.equal(gp.status, 200);
    const nonce = /wait (\S+)/.exec(gp.body)?.[1];
    assert.ok(nonce);
    assert.match(String(gp.headers['content-security-policy']), new RegExp(`script-src 'nonce-${nonce!.replace(/[+/]/g, '\\$&')}'; connect-src 'self'`));
    // OpenRouter: by its state, for this address only.
    const authorize = new URL(openRouterLogin('td-alice', 'openrouter', `https://${HOST}:0`));
    const state = new URL(authorize.searchParams.get('callback_url')!).searchParams.get('state')!;
    assert.equal((await g(`/oauth/cb/openrouter?state=other&code=c`)).status, 403);
    const or = await g(`/oauth/cb/openrouter?state=${state}&code=c`);
    assert.equal(or.status, 200);
    assert.match(or.body, /connected for td-alice/);
  } finally {
    await l.stop();
    S.setSigninIo(null);
  }
});

test('listener: a renewed certificate counts without a restart; none or an expired one: not listening, and why', async () => {
  const first = makeCert('a');
  const second = makeCert('b');
  const file = path.join(dir, 'current.pem');
  fs.copyFileSync(first.file, file);
  const said: string[] = [];
  const l = S.signinListener({ host: HOST, port: 0, addr: '127.0.0.1', cert: file }, (s) => said.push(s));
  await l.tick();
  const port = l.port()!;
  try {
    const before = (await get(port, '/', { ca: first.cert })).fingerprint;
    fs.copyFileSync(second.file, file);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(file, t, t);
    await l.tick();
    assert.equal(l.port(), port, 'same listener');
    const afterRenew = (await get(port, '/', { ca: second.cert })).fingerprint;
    assert.notEqual(afterRenew, before);
    assert.ok(said.some((s) => /renewed certificate/.test(s)));
    // An unreadable new file keeps the current certificate while it is valid.
    fs.writeFileSync(file, 'broken');
    await l.tick();
    assert.equal(l.port(), port);
    // Past its end: the listener stops and says why.
    await l.tick(Date.now() + 5 * 86400_000);
    assert.equal(l.port(), null);
    assert.match(l.problem() ?? '', /not listening/);
  } finally {
    await l.stop();
  }
  const none = S.signinListener({ host: HOST, port: 0, addr: '127.0.0.1', cert: path.join(dir, 'missing.pem') }, () => {});
  await none.tick();
  assert.equal(none.port(), null);
  assert.match(none.problem() ?? '', /no certificate at/);
  // The routes see no address then, and the reason.
  S.setSigninReturn({ cfg: { host: HOST, port: 8444, addr: '127.0.0.1', cert: 'x' }, l: none });
  assert.equal(S.signinReturnBase(), null);
  assert.match(S.signinReturnProblem() ?? '', /no certificate/);
  S.setSigninReturn(null);
});

test('rate limit on the listener: too many requests from one address get 429', async () => {
  const srv = http.createServer(S.signinHandler({ host: HOST, port: 8444 }, new S.RateLimit(2)));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as import('node:net').AddressInfo).port;
  const plain = (p: string) =>
    new Promise<number>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: p, agent: false, headers: { host: HOST } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on('error', reject);
    });
  try {
    assert.deepEqual([await plain('/'), await plain('/'), await plain('/')], [404, 404, 429]);
  } finally {
    srv.close();
  }
});

test('web return: once, for that person and connector, within 15 minutes', () => {
  S.markWebReturn('td-alice', 'notion', 'td.example.com', 0);
  assert.equal(S.takeWebReturn('td-bob', 'notion', 1), null);
  assert.equal(S.takeWebReturn('td-alice', 'notion', 1), 'td.example.com');
  assert.equal(S.takeWebReturn('td-alice', 'notion', 2), null);
  S.markWebReturn('td-alice', 'notion', 'td.example.com', 0);
  assert.equal(S.takeWebReturn('td-alice', 'notion', 16 * 60_000), null);
});

test("Google's sign-in again on the own address ends in the phone app, the web app it came from, or a line", async () => {
  const { ownAddressEnd } = await import('./googlesignin.ts');
  assert.deepEqual(ownAddressEnd({ state: 'running' }), {});
  assert.deepEqual(ownAddressEnd({ state: 'ok', app: true, to: 'taskdesk://logins?connectorLogin=gmail&ok=1', back: 'connectorLogin=gmail&ok=1' }), { to: 'taskdesk://logins?connectorLogin=gmail&ok=1' });
  assert.deepEqual(ownAddressEnd({ state: 'ok', app: false, to: '/?x', back: 'connectorLogin=gmail&ok=1', web: 'td.example.com' }), { to: 'https://td.example.com/?connectorLogin=gmail&ok=1' });
  assert.match(ownAddressEnd({ state: 'ok', to: '/?x', back: 'b', web: null }).message ?? '', /go back to Taskdesk/);
  assert.match(ownAddressEnd({ state: 'error', error: 'Google said no.', to: '/?x', back: 'b' }).message ?? '', /Google said no\. Start it again/);
});

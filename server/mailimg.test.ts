import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { blocked, checkPath, fetchable, fetchImage, imageLinks, imagePath, serveMailImage } from './mailimg.ts';

test('imageLinks: every remote image of a mail, as the DOM reads it, signed for that person only', () => {
  const html = `<img src="https://cdn.example.com/a.png?x=1&amp;y=2"><td background='http://example.com/bg.jpg'>
    <img srcset="https://example.com/s1.png 1x, https://example.com/s2.png 2x"><div style="background:url(&quot;https://example.com/c.png&quot;)"></div>
    <style>.h{background-image:url('https://example.com/d.png')}</style><img src="cid:logo"><img src="data:image/png;base64,AA==">`;
  const links = imageLinks('alice', html);
  assert.deepEqual(Object.keys(links).sort(), ['http://example.com/bg.jpg', 'https://cdn.example.com/a.png?x=1&y=2', 'https://example.com/c.png', 'https://example.com/d.png', 'https://example.com/s1.png', 'https://example.com/s2.png']);
  const p = links['https://cdn.example.com/a.png?x=1&y=2'];
  assert.equal(checkPath('alice', p), 'https://cdn.example.com/a.png?x=1&y=2');
  // Another person, a changed address or a made-up signature: nothing.
  assert.equal(checkPath('bob', p), null);
  assert.equal(checkPath(null, p), null);
  assert.equal(checkPath('alice', p.replace(/\/[^/]+$/, `/${Buffer.from('http://127.0.0.1/').toString('base64url')}`)), null);
  assert.equal(checkPath('alice', '/mailimg/xxxxxxxxxxxxxxxxxxxxxxxxxxx/aHR0cDovL2V4YW1wbGUuY29t'), null);
  assert.equal(imagePath('alice', 'https://example.com/x.png'), imagePath('alice', 'https://example.com/x.png'));
});

test('fetchable / blocked: only public http(s) addresses on usual ports', () => {
  assert.ok(fetchable('https://example.com/a.png'));
  assert.ok(fetchable('http://example.com:8080/a.png'));
  for (const bad of ['http://127.0.0.1/a', 'http://10.1.2.3/', 'http://100.64.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://[fd00::1]/', 'http://localhost/', 'http://box.tailXXXX.ts.net/', 'http://printer.local/', 'file:///etc/passwd', 'ftp://example.com/', 'https://user:pw@example.com/', 'https://example.com:22/', 'javascript:alert(1)']) {
    assert.equal(fetchable(bad), null, bad);
  }
  assert.ok(blocked('64:ff9b::7f00:1'));
  assert.ok(blocked('2002:7f00:1::1'));
  assert.ok(blocked('192.168.1.1'));
  assert.ok(!blocked('203.0.113.10'));
  assert.ok(!blocked('2606:2800:220:1:248:1893:25c8:1946'));
});

test('fetchImage refuses internal addresses before any connection', async () => {
  assert.deepEqual(await fetchImage('http://127.0.0.1:8080/x.png'), { status: 403, error: 'not a public address' });
  // A name that resolves to this machine is refused at the DNS answer.
  const r = await fetchImage('http://localhost.example.invalid.localhost/x.png');
  assert.equal(r.status, 403);
});

function fakeRes() {
  const out: { status?: number; headers?: Record<string, unknown>; body?: unknown } = {};
  const res = {
    headersSent: false,
    writeHead(status: number, headers?: Record<string, unknown>) {
      out.status = status;
      out.headers = headers;
      return res;
    },
    end(body?: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as ServerResponse, out };
}

test('serveMailImage: a valid signature gets the image with safe headers; anything else 403, fetch errors as status only', async () => {
  const p = imagePath('alice', 'https://example.com/a.png');
  const asked: string[] = [];
  const ok = async (a: string) => (asked.push(a), { status: 200, type: 'image/png', body: Buffer.from('PNG') });
  const get = { method: 'GET' } as IncomingMessage;
  const a = fakeRes();
  await serveMailImage('alice', get, a.res, p, ok);
  assert.equal(a.out.status, 200);
  assert.deepEqual(asked, ['https://example.com/a.png']);
  assert.equal(a.out.headers?.['content-type'], 'image/png');
  assert.equal(a.out.headers?.['x-content-type-options'], 'nosniff');
  assert.match(String(a.out.headers?.['content-security-policy']), /sandbox/);
  const b = fakeRes();
  await serveMailImage('bob', get, b.res, p, ok);
  assert.equal(b.out.status, 403);
  assert.equal(asked.length, 1);
  const c = fakeRes();
  await serveMailImage('alice', get, c.res, p, async () => ({ status: 415, error: 'not an image' }));
  assert.deepEqual([c.out.status, c.out.body], [415, undefined]);
  const d = fakeRes();
  await serveMailImage('alice', { method: 'POST' } as IncomingMessage, d.res, p, ok);
  assert.equal(d.out.status, 405);
});

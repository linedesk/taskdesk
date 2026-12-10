const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { listen, resultPage } = require('./oauthcallback.cjs');

function get(port, path, host = `127.0.0.1:${port}`) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the result page escapes the name and the error', () => {
  assert.match(resultPage('notion', true), /<title>Signed in to notion<\/title>/);
  const bad = resultPage('<x>', false, 'bad "err" & <b>');
  assert.match(bad, /<title>Sign-in to &#60;x&#62; failed<\/title>/);
  assert.doesNotMatch(bad, /<b>|<x>/);
});

test('the listener takes one answer of the sign-in, on its own host and path only, then closes', async () => {
  const handed = [];
  const done = [];
  const w = await listen({ connector: 'notion', finish: async (url) => (handed.push(url), { ok: true }), done: (r) => done.push(r) });
  try {
    assert.equal(w.redirect, `http://127.0.0.1:${w.port}/oauth/cb`);
    assert.equal((await get(w.port, '/oauth/cb?code=c&state=s', 'evil.example.com')).status, 421);
    assert.equal((await get(w.port, '/other?code=c&state=s')).status, 404);
    assert.equal((await get(w.port, '/oauth/cb?code=c')).status, 400);
    assert.equal(handed.length, 0);
    const ok = await get(w.port, '/oauth/cb?code=abc&state=s1');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['cache-control'], 'no-store');
    assert.equal(ok.headers['referrer-policy'], 'no-referrer');
    assert.match(ok.body, /Signed in to notion/);
    assert.deepEqual(handed, [`http://127.0.0.1:${w.port}/oauth/cb?code=abc&state=s1`]);
    assert.deepEqual(done, [{ name: 'notion', ok: true, error: '' }]);
    await assert.rejects(get(w.port, '/oauth/cb?code=abc&state=s1'), 'closed after one answer');
  } finally {
    w.close();
  }
});

test('a refused finish shows on the page and in the result', async () => {
  const done = [];
  const w = await listen({ connector: 'notion', finish: async () => ({ ok: false, error: 'State <expired>' }), done: (r) => done.push(r) });
  try {
    const r = await get(w.port, '/oauth/cb?code=abc&state=s1');
    assert.equal(r.status, 400);
    assert.match(r.body, /State &#60;expired&#62;/);
    assert.deepEqual(done, [{ name: 'notion', ok: false, error: 'State <expired>' }]);
  } finally {
    w.close();
  }
});

test('no listener for a name that is no connector', async () => {
  await assert.rejects(listen({ connector: '../x', finish: async () => ({ ok: true }) }));
});

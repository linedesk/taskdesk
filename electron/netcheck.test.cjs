const test = require('node:test');
const assert = require('node:assert/strict');
const n = require('./netcheck.cjs');

test('verdict: the server answers wins', () => {
  assert.equal(n.verdictOf({ network: true, dns: false, internet: false, ping: false, server: true }), 'ok');
});

test('verdict: no interface is offline', () => {
  assert.equal(n.verdictOf({ network: false, dns: null, internet: null, ping: null, server: false }), 'offline');
});

test('verdict: a Wi-Fi without internet', () => {
  assert.equal(n.verdictOf({ network: true, dns: false, internet: false, ping: false, server: false }), 'nointernet');
  assert.equal(n.verdictOf({ network: true, dns: true, internet: false, ping: false, server: false }), 'nointernet');
});

test('verdict: a sign-in page', () => {
  assert.equal(n.verdictOf({ network: true, dns: true, internet: 'portal', ping: false, server: false }), 'portal');
});

test('verdict: DNS dead, line alive', () => {
  assert.equal(n.verdictOf({ network: true, dns: false, internet: false, ping: true, server: false }), 'dns');
});

test('verdict: internet works, only the server is gone', () => {
  assert.equal(n.verdictOf({ network: true, dns: true, internet: true, ping: false, server: false }), 'server');
  assert.equal(n.verdictOf({ network: true, dns: true, internet: true, ping: true, server: null }), 'server');
});

test('report has a row per check', () => {
  const r = n.reportOf({ network: true, dns: true, internet: 'portal', ping: null, server: false }, 1);
  assert.equal(r.title, 'This Wi-Fi wants you to sign in');
  assert.deepEqual(
    r.checks.map((c) => `${c.id}:${c.state}`),
    ['network:ok', 'dns:ok', 'internet:fail', 'ping:skip', 'server:fail'],
  );
});

test('ping arguments per platform', () => {
  assert.deepEqual(n.pingArgs('win32'), ['ping', ['-n', '1', '-w', '2000', '1.1.1.1']]);
  assert.equal(n.pingArgs('darwin')[0], '/sbin/ping');
  assert.deepEqual(n.pingArgs('linux')[1], ['-c', '1', '-W', '2', '1.1.1.1']);
});

test('internet check: 204 ok, other status is a portal, error is none', async () => {
  assert.equal(await n.checkInternet(async () => ({ status: 204 })), true);
  assert.equal(await n.checkInternet(async () => ({ status: 302 })), 'portal');
  assert.equal(await n.checkInternet(async () => { throw new Error('ENOTFOUND'); }), false);
});

test('ping check reads the exit code', async () => {
  assert.equal(await n.checkPing((_c, _a, _o, cb) => cb(null), 'linux'), true);
  assert.equal(await n.checkPing((_c, _a, _o, cb) => cb(new Error('100% loss')), 'linux'), false);
});

test('runChecks: offline skips the rest', async () => {
  let ran = false;
  const r = await n.runChecks({ online: false, dnsCheck: async () => ((ran = true), true) });
  assert.equal(r.verdict, 'offline');
  assert.equal(ran, false);
});

test('runChecks: all checks together', async () => {
  const r = await n.runChecks({
    online: true,
    server: async () => false,
    dnsCheck: async () => true,
    internetCheck: async () => true,
    pingCheck: async () => true,
  });
  assert.equal(r.verdict, 'server');
  assert.ok(r.checks.every((c) => c.state === (c.id === 'server' ? 'fail' : 'ok')));
});

test('runChecks: a server check that throws counts as down', async () => {
  const r = await n.runChecks({
    online: true,
    server: () => { throw new Error('x'); },
    dnsCheck: async () => false,
    internetCheck: async () => false,
    pingCheck: async () => false,
  });
  assert.equal(r.verdict, 'nointernet');
});

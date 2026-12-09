// Tests of the hosted provisioner's pure parts (hosted/lib.mjs): the user data, the cap and the provider
// adapters against a fake API. The real run is in docs/hosted.md ("Tested").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { userData, checkSlug, secretName, overCap, contabo, hetzner, PLANS } from './lib.mjs';

const TOKEN = 'tdc1_' + 'A'.repeat(22) + '_' + 'b'.repeat(43);

test('user data: the claim, stable channel and limits, root-only, no backup secrets', () => {
  const ud = userData({ claim: TOKEN });
  assert.match(ud, /^#cloud-config\n/);
  assert.match(ud, /TASKDESK_NETWORK=mesh/);
  assert.match(ud, new RegExp(`TASKDESK_CLAIM=${TOKEN}`));
  assert.match(ud, /TASKDESK_UPDATE_CHANNEL=stable/);
  assert.match(ud, /WITH_LIMITS=1/);
  assert.match(ud, /permissions: '0600'/);
  assert.doesNotMatch(ud, /WITH_BACKUP|backup\.env|restic|AWS_/);
  assert.match(ud, /curl -fsSL https:\/\/taskdesk\.dev\/install\.sh \| bash/);
});

test('user data: the bootstrap env reads back in bash, owner name quotes intact', () => {
  const ud = userData({ claim: TOKEN, owner: { id: 'admin', name: "Ada O'Neil" } });
  const env = ud.split('content: |\n')[1].split('\nruncmd:')[0].split('\n').map((l) => l.replace(/^ {6}/, '')).join('\n');
  const out = execFileSync('bash', ['-c', 'set -a; eval "$1"; printf "%s|%s|%s" "$TASKDESK_OWNER_NAME" "$TASKDESK_NETWORK" "$TASKDESK_UPDATE_CHANNEL"', '_', env], { encoding: 'utf8' });
  assert.equal(out, "Ada O'Neil|mesh|stable");
});

test('user data: no root password, no password SSH, before the install', () => {
  const ud = userData({ claim: TOKEN });
  assert.match(ud, /^ssh_pwauth: false$/m);
  const run = ud.split('runcmd:\n')[1];
  assert.ok(run.indexOf('[passwd, -l, root]') < run.indexOf('install.sh'));
  assert.ok(run.indexOf('PasswordAuthentication no') < run.indexOf('install.sh'));
});

test('user data refuses a missing or odd claim and channel', () => {
  assert.throws(() => userData({ claim: 'nope' }));
  assert.throws(() => userData({ claim: TOKEN, channel: 'trunk' }));
});



test('customer names and secret names', () => {
  assert.equal(checkSlug('acme-gmbh'), 'acme-gmbh');
  for (const bad of ['', 'ab', 'Acme', '-acme', 'a_b_c', 'x'.repeat(25)]) assert.throws(() => checkSlug(bad));
  assert.equal(secretName('acme-gmbh', 'CLAIM'), 'HOSTED_ACME_GMBH_CLAIM');
});

test('cap: refuses a server that would pass it', () => {
  assert.equal(overCap([], 8.4, 30), null);
  assert.deepEqual(overCap([{ eur: 8.4 }, { eur: 8.4 }, { eur: 8.4 }], 8.4, 30), { spent: 25.200000000000003, add: 8.4, cap: 30 });
});

function fake(answers) {
  const calls = [];
  const http = async (method, path, body) => {
    calls.push({ method, path, body });
    const a = answers[`${method} ${path}`];
    return typeof a === 'function' ? a(body) : a || {};
  };
  return { http, calls };
}

test('Contabo: create in the EU with the plan product and the user data', async () => {
  const { http, calls } = fake({ 'POST /v1/compute/instances': { data: [{ instanceId: 42 }] } });
  const r = await contabo.create(http, { plan: 'cloud', name: 'taskdesk-a', userData: '#cloud-config\n' });
  assert.deepEqual(r, { id: '42', eur: 8.4 });
  assert.equal(calls[0].body.productId, PLANS.cloud.contabo.productId);
  assert.equal(calls[0].body.region, 'EU');
  assert.equal(calls[0].body.userData, '#cloud-config\n');
  assert.equal(calls[0].body.sshKeys, undefined);
});

test('Contabo: destroy wipes first, then cancels; --pool only wipes', async () => {
  const inst = (cancelDate) => ({ data: [{ instanceId: 42, status: 'running', cancelDate }] });
  let f = fake({ 'GET /v1/compute/instances/42': inst(null) });
  await contabo.destroy(f.http, '42');
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.path}`), ['PUT /v1/compute/instances/42', 'PATCH /v1/compute/instances/42', 'GET /v1/compute/instances/42', 'POST /v1/compute/instances/42/cancel']);
  assert.match(f.calls[0].body.userData, /^#cloud-config\nssh_pwauth: false\n/);
  f = fake({});
  await contabo.destroy(f.http, '42', { pool: true });
  assert.ok(!f.calls.some((c) => c.path.endsWith('/cancel')));
  f = fake({ 'GET /v1/compute/instances/42': inst('2027-01-07') });
  await contabo.destroy(f.http, '42');
  assert.ok(!f.calls.some((c) => c.path.endsWith('/cancel')), 'a cancelled server is not cancelled twice');
});

test('Contabo: get reads status and IP', async () => {
  const { http } = fake({ 'GET /v1/compute/instances/42': { data: [{ instanceId: 42, status: 'running', ipConfig: { v4: { ip: '192.0.2.7' } }, displayName: 'x' }] } });
  assert.deepEqual(await contabo.get(http, '42'), { id: '42', status: 'running', ip: '192.0.2.7', name: 'x', cancelDate: null });
});

test('Hetzner: create and delete', async () => {
  const { http, calls } = fake({ 'POST /servers': { server: { id: 7 } } });
  assert.deepEqual(await hetzner.create(http, { plan: 'team', name: 'n', userData: 'u' }), { id: '7', eur: PLANS.team.hetzner.eur });
  assert.equal(calls[0].body.server_type, 'cx53');
  await hetzner.destroy(http, '7');
  assert.equal(calls[1].method, 'DELETE');
});

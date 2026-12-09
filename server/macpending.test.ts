// Pairing requests that no longer wait: another computer that asked once and went offline is dropped after the grace,
// instead of staying in ⇧D's list until a new pairing (issue #879). One that is connected right now always stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-macpending-'));
process.env.TASKDESK_DATA = dir;
process.env.HOME = dir;
process.env.TASKDESK_MODE = 'server';
process.env.TASKDESK_MOBILE = '0';

const mc = await import('./macchannel.ts');

test('pendingStale: only a request whose computer is away and did not ask within the grace', () => {
  const now = 10_000_000;
  const p = { id: 'n1', name: 'old-mac', at: now - mc.PENDING_GRACE_MS - 1 };
  assert.equal(mc.pendingStale(p, false, now), true);
  assert.equal(mc.pendingStale(p, true, now), false, 'connected now: it still waits');
  assert.equal(mc.pendingStale({ ...p, at: now - 30_000 }, false, now), false, 'asked a moment ago (it reconnects within a minute)');
});

test('an offline computer’s old pairing request is gone from the status and from the file; Allow cannot pick it', () => {
  const now = Date.now();
  const old = { id: 'nOld', name: 'other-mac', at: now - 3 * 3600_000 };
  const recent = { id: 'nNew', name: 'new-mac', at: now - 20_000 };
  fs.writeFileSync(path.join(dir, 'mac.json'), JSON.stringify({ multi: true, macs: {}, all: {}, primary: {}, pending: { '': old }, pendingAll: { '': { nOld: old, nNew: recent } }, quiet: {} }));
  const st = mc.macStatus(null);
  assert.deepEqual(st.pendingList.map((p) => p.id), ['nNew']);
  assert.equal(st.pending?.id, 'nNew');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'mac.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved.pendingAll['']), ['nNew']);
  assert.equal(saved.pending[''].id, 'nNew');

  // Only the stale one left: nothing waits any more, and Allow says so instead of pairing the offline computer.
  fs.writeFileSync(path.join(dir, 'mac.json'), JSON.stringify({ multi: true, macs: {}, all: {}, primary: {}, pending: { '': old }, pendingAll: { '': { nOld: old } }, quiet: {} }));
  assert.throws(() => mc.answerPairing(null, true), /No Mac waits/);
  assert.equal(mc.macStatus(null).pending, null);
  assert.deepEqual(mc.macStatus(null).macs, []);
});

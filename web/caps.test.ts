import { test } from 'node:test';
import assert from 'node:assert/strict';
import { has, helpRowShown, serverCaps, type Caps } from './caps.ts';

const make = (over: Partial<Caps> = {}): Caps => ({ ...serverCaps(null), server: false, electron: false, updater: false, ...over });

test('an older server without caps: everything shows as before', () => {
  const c = make({ server: true });
  for (const k of ['⇧I', '⇧B', '⌃⌥R', '⇧D', '⇧D, C']) assert.equal(helpRowShown(k, c), true, k);
});

test('a plain Mac in a browser: no iPhone, no Taskdesk Chrome, no voice, no update, no Mac app keys', () => {
  const c = make({ ...serverCaps({ serverLinked: false, mobile: false, push: false, dictation: false, awakeReady: false }) });
  for (const k of ['⇧I', '⇧B', '⌃⌥R', '⇧U', '⌥⌘P', '⇧D', '⇧D, C']) assert.equal(helpRowShown(k, c), false, k);
  assert.equal(helpRowShown('⇧W', c), true);
  assert.equal(helpRowShown('⌘K', c), true);
});

test('our shared server: everything it has shows', () => {
  const c = make({ server: true, electron: true, updater: true, multiplayer: true, incognito: true });
  for (const k of ['⇧I', '⇧B', '⇧V', '⌃⌥R', '⇧U', '⌥⌘P', '⇧D']) assert.equal(helpRowShown(k, c), true, k);
  assert.equal(helpRowShown('⇧W', c), false);
  assert.equal(has('incognito', c), true);
  assert.equal(has('logins', c), true);
});

test('a Mac linked to a server shows its Taskdesk Chrome', () => {
  assert.equal(has('browser', make({ serverLinked: true })), true);
  assert.equal(has('browser', make({ serverLinked: false })), false);
});

test('a server on the Taskdesk network only (no phone listener): ⇧I and Connect phone still add a phone (#1372)', () => {
  const mesh = make({ server: true, ...serverCaps({ mobile: false, mesh: true }) });
  assert.equal(has('iphone', mesh), false, 'no Settings › Phone app');
  assert.equal(has('phone', mesh), true, 'Add a phone on the Taskdesk network');
  assert.equal(helpRowShown('⇧I', mesh), true);
  const listener = make({ server: true, ...serverCaps({ mobile: true, mesh: false }) });
  assert.equal(has('phone', listener), true);
  const neither = make({ server: true, ...serverCaps({ mobile: false, mesh: false }) });
  assert.equal(has('phone', neither), false, 'no way to add a phone: not offered');
  assert.equal(helpRowShown('⇧I', neither), false);
});

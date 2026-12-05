// Protected connectors of a Bot's team (vaultmcp.ts): a Bot owned by one person may ask for the protected connectors of
// its manager and team; each request belongs to (and is approved on the phone of) the person whose account it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-vaultteam-'));
process.env.TASKDESK_DATA = data;
const person = (id: string, name: string) => ({
  id,
  name,
  logins: [`${id}@example.com`],
  linuxUser: `td-${id}`,
  admin: false,
  git: { name, email: `${id}@example.com` },
  gateway: { port: 7400 },
  accountOrder: [],
  allowAgentWake: 'no',
});
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann'), person('bob', 'Bob')] }));

const v = await import('./vault.ts');
const store = await import('./store.ts');
const { taskVaults, findTaskVault, vaultPeople, askAhead } = await import('./vaultmcp.ts');

v._reset();
const annMail = v.addAccount('ann', 'google', 'ann@acme.example');
const bobMail = v.addAccount('bob', 'google', 'bob@acme.example');
const bot = { name: 'Credits', face: '🤖', job: 'j', budget: 0, level: 1 as const, dir: '/tmp', since: 0 };

test('a plain task sees only its owner’s protected connectors', () => {
  const t = { owner: 'ann' };
  assert.deepEqual(vaultPeople(t), ['ann']);
  assert.deepEqual(
    taskVaults(t).map((c) => [c.name, c.person]),
    [['google-acme', 'ann']],
  );
});

test('a Bot sees its manager’s and team’s connectors, under names of their own', () => {
  const t = { owner: 'ann', bot: { ...bot, manager: 'bob', team: ['bob', 'nobody'] } } as Parameters<typeof taskVaults>[0];
  // Unknown people are dropped.
  assert.deepEqual(vaultPeople(t), ['ann', 'bob']);
  assert.deepEqual(
    taskVaults(t).map((c) => [c.name, c.connector, c.person, c.account.email]),
    [
      ['google-acme', 'google-acme', 'ann', 'ann@acme.example'],
      ['google-acme-bob', 'google-acme', 'bob', 'bob@acme.example'],
    ],
  );
  // By server name, by plain connector name (the owner's first), by email.
  assert.equal(findTaskVault(t, 'google-acme-bob')?.person, 'bob');
  assert.equal(findTaskVault(t, 'google-acme')?.person, 'ann');
  assert.equal(findTaskVault(t, 'Bob@acme.example')?.person, 'bob');
  assert.equal(findTaskVault({ owner: 'ann' }, 'bob@acme.example'), undefined);
});

test('protected_access for a teammate’s account asks that teammate, not the owner', () => {
  const t = store.createTask({ prompt: 'p', cwd: '/tmp', model: 'm', owner: 'ann' });
  assert.throws(() => askAhead(t.id, 'bob@acme.example', 'Read the AWS sign-up code', {}), /not a protected connector/);
  store.updateTask(t.id, { bot: { ...bot, manager: 'bob', team: ['bob'] } });
  const r = askAhead(t.id, 'bob@acme.example', 'Read the AWS sign-up code', {});
  assert.equal(r.grant.person, 'bob');
  assert.equal(r.grant.account, bobMail.id);
  assert.equal(r.vault.name, 'google-acme-bob');
  assert.equal(v.grantsOf('bob').length, 1);
  assert.equal(v.grantsOf('ann').length, 0);
  // Only bob's phone can approve it.
  assert.throws(() => v.approve('ann', r.grant.id, 'x'.repeat(40), 3600), /No such request/);
  v.approve('bob', r.grant.id, 'x'.repeat(40), 3600);
  assert.equal(askAhead(t.id, 'google-acme-bob', 'again', {}).already, true);
  // The owner's own account is still asked of the owner.
  assert.equal(askAhead(t.id, 'google-acme', 'Own mail', {}).grant.person, 'ann');
  assert.equal(annMail.connector, 'google-acme');
});

// Bot settings › Owner: a Bot handed over to another person runs as their user (folder in their home, a new session),
// its cards go to them, and the old owner leaves its team. Only the owner, never the Bot itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-bothandover-'));
const data = path.join(dir, 'data');
fs.mkdirSync(path.join(data, 'events'), { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');
process.env.TASKDESK_PEOPLE_HOME = path.join(dir, 'home');
const person = (id: string, name: string, admin: boolean) => ({ id, name, logins: [`${id}@example.com`], linuxUser: `td-${id}`, admin, git: { name, email: `${id}@example.com` }, gateway: { port: 7400 }, accountOrder: [], allowAgentWake: 'no' });
fs.writeFileSync(path.join(data, 'people.json'), JSON.stringify({ people: [person('ann', 'Ann', false), person('bob', 'Bob', false), person('cid', 'Cid', true)] }));

const store = await import('./store.ts');
const { callApi } = await import('./tools.ts');
const { needsPerson } = await import('../web/view.ts');
const ctx = (p: string) => ({ person: p, actor: { kind: 'person' as const, person: p } });

function bot() {
  const t = store.createTask({ prompt: 'x', cwd: path.join(dir, 'home', 'td-ann', 'Source'), model: 'opus', owner: 'ann' });
  store.updateTask(t.id, { sessionId: 'old-session', bot: { name: 'Credits', face: '💳', job: 'Get credits.', budget: 0, level: 3, dir: '~/.claude/bots/c', since: 1, metric: null, spends: [], team: ['bob'], manager: 'bob' } as never });
  return t;
}

test('the owner hands a Bot over: new owner, folder in their home, new session, old owner out of it', async () => {
  const t = bot();
  const res = await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/bot`, { owner: 'bob' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const now = store.getTask(t.id)!;
  assert.equal(now.owner, 'bob');
  assert.equal(now.cwd, path.join(dir, 'home', 'td-bob', 'Source'));
  assert.equal(now.sessionId, null);
  assert.equal(now.ownerFrom, 'ann');
  assert.equal(now.bot!.team, undefined, 'bob is the owner now, ann is out');
  assert.equal(now.bot!.manager, undefined, 'the manager is the owner');
  assert.equal(needsPerson(now, 'bob'), true);
  assert.equal(needsPerson(now, 'ann'), false);
});

test('only the owner hands over, never the Bot itself', async () => {
  const t = bot();
  assert.equal((await callApi(ctx('bob'), 'POST', `/api/tasks/${t.id}/bot`, { owner: 'bob' })).status, 403);
  const self = { person: 'ann', actor: { kind: 'agent' as const, taskId: t.id, person: 'ann' } };
  assert.equal((await callApi(self, 'POST', `/api/tasks/${t.id}/bot`, { owner: 'bob' })).status, 403);
  assert.equal((await callApi(ctx('ann'), 'POST', `/api/tasks/${t.id}/bot`, { owner: 'zed' })).status, 400);
  assert.equal((await callApi(ctx('cid'), 'POST', `/api/tasks/${t.id}/bot`, { owner: 'bob' })).status, 403, 'an admin of another person’s Bot');
  assert.equal(store.getTask(t.id)!.owner, 'ann');
});

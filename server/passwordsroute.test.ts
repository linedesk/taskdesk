// Settings › Passwords' API (routes/passwords.ts) for the setup agent: on a yes on its card it makes the person's first
// vault itself (no UI needed), but what removes or weakens one stays the person's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-pwroute-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
process.env.TASKDESK_MODE = 'server';
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude');

const { callApi } = await import('./tools.ts');
const { LOCAL_CTX } = await import('./ctx.ts');
const { getSettings } = await import('./settings.ts');
const { SETUP_ITEMS } = await import('./setupitems.ts');

const agent: import('./ctx.ts').Ctx = { ...LOCAL_CTX, via: 'task-1' };

test('the setup agent turns Passwords on and makes the first vault through the API alone', async () => {
  assert.equal((await callApi(agent, 'POST', '/api/settings', { features: { passwords: true } })).status, 200);
  assert.equal(getSettings(null).features.passwords, true);
  const made = await callApi(agent, 'POST', '/api/passwords/vault', { name: 'Agents', level: 'free' });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const slug = (made.body as { vault: { slug: string; level: string } }).vault.slug;
  assert.equal((made.body as { vault: { level: string } }).vault.level, 'free');
  const page = (await callApi(agent, 'GET', '/api/passwords')).body as { available: boolean; vaults: { slug: string }[] };
  assert.equal(page.available, true);
  assert.deepEqual(page.vaults.map((v) => v.slug), [slug]);
  // It adds into it...
  assert.equal((await callApi(agent, 'POST', '/api/passwords/item', { slug, title: 'Example', urls: ['https://example.com'], username: 'bot@example.com', password: 'x-1-y-2-z-3' })).status, 200);
  // ...but deleting, renaming, a lower level and revealing stay the person's.
  for (const [what, body] of [['delete-vault', { slug }], ['rename', { slug, name: 'Mine' }], ['level', { slug, level: 'free' }], ['reveal', { slug, id: 'x' }]] as const)
    assert.equal((await callApi(agent, 'POST', `/api/passwords/${what}`, body)).status, 403, what);
  // A vault that asks needs the phone app first: the call says so (the agent then offers a free one).
  const asks = await callApi(agent, 'POST', '/api/passwords/vault', { name: 'Cards', level: 'approval' });
  assert.equal(asks.status, 400);
  assert.match(String((asks.body as { error: string }).error), /phone/);
});

test('the setup step offers to make the vault in the chat and names the calls', () => {
  const logins = SETUP_ITEMS.find((i) => i.id === 'logins')!;
  assert.match(logins.agent.how, /ask_user/);
  assert.match(logins.agent.how, /Make a vault for your agents \(Recommended\)/);
  assert.match(logins.agent.how, /POST \/api\/settings` with `\{features: \{passwords: true\}\}/);
  assert.match(logins.agent.how, /POST \/api\/passwords\/vault/);
  assert.match(logins.agent.how, /POST \/api\/passwords\/import/);
  assert.ok(logins.manual.steps.some((s) => s.includes('always listed')));
});

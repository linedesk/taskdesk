// A send the phone repeats after it lost the answer (same Idempotency-Key) runs once (idempotency.ts, mobile.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'td-idem-data-'));
process.env.TASKDESK_DATA = data;
const { mobileHandler, mobileToken } = await import('./mobile.ts');
const { idempotent, resetIdempotency, validKey, KEEP_MS } = await import('./idempotency.ts');
after(() => fs.rmSync(data, { recursive: true, force: true }));
beforeEach(() => resetIdempotency());

/** The phone listener with a fake API that makes a "task" per call (the first after `slow` ms). */
async function listener(slow = 0) {
  const made: string[] = [];
  const api = async (_ctx: unknown, req: http.IncomingMessage, res: http.ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as { prompt?: string };
    if (slow && made.length === 0) await new Promise((r) => setTimeout(r, slow));
    made.push(body.prompt ?? '');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: `t${made.length}`, prompt: body.prompt }));
  };
  const server = http.createServer(mobileHandler(api, () => {}, async () => undefined));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (p: string, body: unknown, key?: string) =>
    fetch(base + p, { method: 'POST', body: JSON.stringify(body), headers: { authorization: `Bearer ${mobileToken()}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) } });
  return { made, post, close: () => server.close() };
}

test('a new task sent again with the same key is made once and both get the same answer', async () => {
  const l = await listener();
  try {
    const a = await l.post('/api/tasks', { prompt: 'hi', id: 'abc' }, 'new-task:abc');
    const b = await l.post('/api/tasks', { prompt: 'hi', id: 'abc' }, 'new-task:abc');
    assert.deepEqual(await a.json(), { id: 't1', prompt: 'hi' });
    assert.deepEqual(await b.json(), { id: 't1', prompt: 'hi' });
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    // Every answer says the server dedups, so the phone may send a lost one again.
    assert.equal(a.headers.get('x-taskdesk-idempotent'), '1');
    assert.equal(b.headers.get('x-taskdesk-idempotent'), '1');
    assert.deepEqual(l.made, ['hi']);
    // Another key, or no key: a new request.
    await l.post('/api/tasks', { prompt: 'hi' }, 'new-task:def');
    await l.post('/api/tasks', { prompt: 'hi' });
    assert.equal(l.made.length, 3);
    // The same key on another path is another request.
    await l.post('/api/tasks/t1/reply', { prompt: 'hi' }, 'new-task:abc');
    assert.equal(l.made.length, 4);
  } finally {
    l.close();
  }
});

test('a repeat that comes while the first still runs waits for it and does not run again', async () => {
  const l = await listener(300);
  try {
    const [a, b] = await Promise.all([
      l.post('/api/tasks/t1/reply', { prompt: 'yes' }, 'reply-0123456789'),
      new Promise((r) => setTimeout(r, 50)).then(() => l.post('/api/tasks/t1/reply', { prompt: 'yes' }, 'reply-0123456789')),
    ]);
    assert.deepEqual(await a.json(), await b.json());
    assert.deepEqual(l.made, ['yes']);
  } finally {
    l.close();
  }
});

test("one person's key never answers another's request; GETs and bad keys run as they are", async () => {
  let runs = 0;
  const fake = (method: string, key?: string) =>
    ({ method, url: '/api/tasks', headers: key ? { 'idempotency-key': key } : {} }) as unknown as http.IncomingMessage;
  const res = () => {
    const r = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
    return r;
  };
  const handle = (r: http.ServerResponse) => () => {
    runs++;
    r.statusCode = 200;
    r.end('{}');
  };
  for (const who of ['ann', 'bob']) {
    const r = res();
    await idempotent(who, fake('POST', 'same-key-123'), r, handle(r));
  }
  assert.equal(runs, 2);
  const g = res();
  await idempotent('ann', fake('GET', 'same-key-123'), g, handle(g));
  assert.equal(runs, 3);
  for (const k of ['short', 'has space in it', 'x'.repeat(200)]) assert.equal(validKey(k), false, k);
  assert.equal(validKey('new-task:0a1b2c3d'), true);
  // After KEEP_MS the answer is gone: the same key runs again.
  const r1 = res();
  await idempotent('cy', fake('POST', 'later-key-123'), r1, handle(r1), 0);
  const r2 = res();
  await idempotent('cy', fake('POST', 'later-key-123'), r2, handle(r2), KEEP_MS + 1);
  assert.equal(runs, 5);
});

test('a first request that failed without an answer is not kept: the repeat runs', async () => {
  const fake = { method: 'POST', url: '/api/tasks', headers: { 'idempotency-key': 'fail-key-123' } } as unknown as http.IncomingMessage;
  const r1 = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
  await assert.rejects(idempotent('', fake, r1, () => { throw new Error('boom'); }));
  let ran = false;
  const r2 = new http.ServerResponse({ method: 'POST' } as http.IncomingMessage);
  await idempotent('', fake, r2, () => { ran = true; r2.end('{}'); });
  assert.equal(ran, true);
});

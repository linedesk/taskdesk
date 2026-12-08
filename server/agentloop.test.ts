// Taskdesk's own agent loop (agentloop.ts) against a fake OpenAI-compatible server: a turn with tool calls, resume of
// a session, a failed tool, compaction near the context window, and the provider glue (loopturn.ts, ownLoop).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chatUrl, loadSession, repair, runLoop, askOnce, LoopHttpError, type LoopUsage, type Msg } from './agentloop.ts';
import { loopEndpoint, loopFunctionName } from './loopturn.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-loop-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; usage?: { prompt: number; completion: number }; status?: number; plain?: boolean };
type Req = { messages: Msg[]; tools?: { function: { name: string } }[]; model: string; stream: boolean };

/** A fake chat completions server: answers from `script` in order (streamed as SSE), records every request. */
async function fakeServer(script: Reply[]) {
  const seen: { req: Req; auth: string | undefined; url: string }[] = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ req: JSON.parse(body) as Req, auth: req.headers.authorization, url: req.url ?? '' });
      const r = script[n++] ?? { text: 'done' };
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Insufficient credits' } }));
        return;
      }
      const id = `gen-${n}`;
      const usage = { prompt_tokens: r.usage?.prompt ?? 100, completion_tokens: r.usage?.completion ?? 10, prompt_tokens_details: { cached_tokens: 40 }, cost: 0.0001 };
      if (r.plain) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id, model: 'fake/model', choices: [{ message: { content: r.text ?? '' }, finish_reason: 'stop' }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      res.write(': OPENROUTER PROCESSING\n\n');
      if (r.text) for (const part of r.text.match(/.{1,5}/gs) ?? []) send({ id, model: 'fake/model', choices: [{ delta: { content: part } }] });
      (r.calls ?? []).forEach((c, i) => {
        const args = JSON.stringify(c.args);
        send({ id, choices: [{ delta: { tool_calls: [{ index: i, id: `call_${n}_${i}`, type: 'function', function: { name: c.name, arguments: args.slice(0, 7) } }] } }] });
        send({ id, choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: args.slice(7) } }] } }] });
      });
      send({ id, choices: [{ delta: {}, finish_reason: r.calls?.length ? 'tool_calls' : 'stop' }] });
      send({ id, model: 'fake/model', choices: [], usage });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/api`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const base = (url: string, name: string) => ({ baseUrl: url, apiKey: 'sk-test', model: 'fake/model', system: 'You are a test agent.', sessionFile: path.join(dir, `${name}.json`), cwd: dir });

test('chatUrl adds /v1/chat/completions where needed', () => {
  assert.equal(chatUrl('https://openrouter.ai/api'), 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(chatUrl('http://127.0.0.1:1234/v1/'), 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(chatUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1/chat/completions');
});

test('tool names are valid function names, unique and short', () => {
  assert.equal(loopFunctionName('taskdesk', 'ask_user'), 'mcp__taskdesk__ask_user');
  assert.equal(loopFunctionName('my.server', 'a/b'), 'mcp__my_server__a_b');
  const long = loopFunctionName('x'.repeat(40), 'y'.repeat(40));
  assert.ok(long.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(long));
  assert.notEqual(long, loopFunctionName('x'.repeat(40), 'y'.repeat(39) + 'z'));
});

test('endpoints: bearer key; a custom endpoint also gets x-api-key', () => {
  const or = loopEndpoint({ id: 'openrouter', kind: 'openrouter', name: 'OpenRouter', models: [] }, 'k1');
  assert.equal(or.baseUrl, 'https://openrouter.ai/api');
  assert.equal(or.apiKey, 'k1');
  assert.equal(or.headers['x-api-key'], undefined);
  const custom = loopEndpoint({ id: 'custom', kind: 'anthropic', name: 'Gateway', baseUrl: 'https://gw.example.com/', models: [] }, 'k2');
  assert.equal(custom.baseUrl, 'https://gw.example.com');
  assert.equal(custom.headers['x-api-key'], 'k2');
});

test('a turn with tool calls: writes a file, streams text, reports usage, saves the session', async () => {
  const s = await fakeServer([
    { text: 'Writing the file.', calls: [{ name: 'Write', args: { file_path: 'hello.txt', content: 'hi\n' } }, { name: 'mcp__taskdesk__set_title', args: { title: 'Hello' } }] },
    { calls: [{ name: 'Bash', args: { command: 'cat hello.txt && echo ok' } }] },
    { text: 'Done: hello.txt says hi.' },
  ]);
  const texts: string[] = [];
  const tools: { id: string; name: string; result?: string; isError?: boolean }[] = [];
  const usage: LoopUsage[] = [];
  const titles: unknown[] = [];
  const r = await runLoop({
    ...base(s.url, 'turn'),
    tools: [{ name: 'mcp__taskdesk__set_title', description: 'Name the task', parameters: { type: 'object', properties: { title: { type: 'string' } } }, call: async (a) => (titles.push(a.title), { text: 'ok' }) }],
    onText: (t) => texts.push(t),
    onTool: (id, name, _input, result) => result && tools.push({ id, name, result: result.text, isError: result.isError }),
    onUsage: (u) => usage.push(u),
  }, 'Make hello.txt', 'loop-turn');
  await s.close();
  assert.equal(r.stopped, 'end');
  assert.equal(r.steps, 3);
  assert.equal(r.lastText, 'Done: hello.txt says hi.');
  assert.deepEqual(texts, ['Writing the file.', 'Done: hello.txt says hi.']);
  assert.equal(fs.readFileSync(path.join(dir, 'hello.txt'), 'utf8'), 'hi\n');
  assert.deepEqual(titles, ['Hello']);
  assert.deepEqual(tools.map((t) => t.name), ['Write', 'mcp__taskdesk__set_title', 'Bash']);
  assert.match(tools[2].result!, /hi\nok/);
  assert.equal(usage.length, 3);
  assert.deepEqual({ prompt: usage[0].prompt, cached: usage[0].cached, cost: usage[0].cost, model: usage[0].model }, { prompt: 100, cached: 40, cost: 0.0001, model: 'fake/model' });
  // The request: the system prompt first, built-in and external tools, streamed, the key as a bearer token.
  const first = s.seen[0];
  assert.equal(first.url, '/api/v1/chat/completions');
  assert.equal(first.auth, 'Bearer sk-test');
  assert.equal(first.req.stream, true);
  assert.equal(first.req.messages[0].role, 'system');
  assert.deepEqual(first.req.tools!.map((t) => t.function.name), ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'mcp__taskdesk__set_title']);
  // The tool results went back with their call ids.
  const second = s.seen[1].req.messages;
  assert.deepEqual(second.filter((m) => m.role === 'tool').map((m) => (m as { tool_call_id: string }).tool_call_id), ['call_1_0', 'call_1_1']);
  const saved = loadSession(path.join(dir, 'turn.json'), 'x');
  assert.equal(saved.id, 'loop-turn');
  assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'assistant']);
});

test('resume: the next turn has the conversation; a cut-off tool call gets a result', async () => {
  const file = path.join(dir, 'resume.json');
  // A turn a restart cut off after the model asked for a tool.
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-r', updatedAt: 1, messages: [
    { role: 'user', content: 'First goal' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'Bash', arguments: '{"command":"sleep 100"}' } }] },
  ] }));
  const s = await fakeServer([{ text: 'Back again.' }]);
  const r = await runLoop(base(s.url, 'resume'), 'Go on', 'loop-r');
  await s.close();
  assert.equal(r.lastText, 'Back again.');
  const sent = s.seen[0].req.messages;
  assert.deepEqual(sent.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'user']);
  assert.match((sent[3] as { content: string }).content, /interrupted/);
  assert.equal((sent[4] as { content: string }).content, 'Go on');
  assert.equal(loadSession(file, 'x').messages.length, 5);
  // repair keeps answered calls as they are.
  const ok: Msg[] = [{ role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'Read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'x' }];
  assert.deepEqual(repair(ok), ok);
});

test('a failed tool goes back to the model as an error and the turn goes on', async () => {
  fs.writeFileSync(path.join(dir, 'f.txt'), 'alpha\n');
  const s = await fakeServer([
    { calls: [{ name: 'Edit', args: { file_path: 'f.txt', old_string: 'beta', new_string: 'gamma' } }, { name: 'Nope', args: {} }] },
    { calls: [{ name: 'Edit', args: { file_path: 'f.txt', old_string: 'alpha', new_string: 'gamma' } }] },
    { text: 'Fixed.' },
  ]);
  const errors: boolean[] = [];
  const r = await runLoop({ ...base(s.url, 'fail'), onTool: (_i, _n, _a, res) => res && errors.push(!!res.isError) }, 'Change alpha', 'loop-f');
  await s.close();
  assert.equal(r.lastText, 'Fixed.');
  assert.deepEqual(errors, [true, true, false]);
  const results = s.seen[1].req.messages.filter((m) => m.role === 'tool').map((m) => (m as { content: string }).content);
  assert.match(results[0], /^Error: old_string not found/);
  assert.match(results[1], /no tool "Nope"/);
  assert.equal(fs.readFileSync(path.join(dir, 'f.txt'), 'utf8'), 'gamma\n');
});

test('near the context window the older part is summarized (compaction), the current turn stays', async () => {
  const file = path.join(dir, 'compact.json');
  const old: Msg[] = [];
  for (let i = 0; i < 6; i++) old.push({ role: 'user', content: `Earlier ask ${i} ${'x'.repeat(800)}` }, { role: 'assistant', content: `Earlier answer ${i}` });
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-c', updatedAt: 1, messages: old }));
  const s = await fakeServer([
    { plain: true, text: 'SUMMARY: six asks answered.' },
    { text: 'Still here.', usage: { prompt: 300, completion: 5 } },
  ]);
  const compacted: { before: number; after: number; summary: string }[] = [];
  const r = await runLoop({ ...base(s.url, 'compact'), contextWindow: 1000, onCompact: (before, after, summary) => compacted.push({ before, after, summary }) }, 'New ask', 'loop-c');
  await s.close();
  assert.equal(r.lastText, 'Still here.');
  assert.equal(compacted.length, 1);
  assert.equal(compacted[0].summary, 'SUMMARY: six asks answered.');
  assert.ok(compacted[0].after < compacted[0].before);
  // The summary call has no tools and gets the old conversation; the next call starts with the summary note.
  assert.equal(s.seen[0].req.tools, undefined);
  assert.match((s.seen[0].req.messages[1] as { content: string }).content, /Earlier ask 5/);
  const next = s.seen[1].req.messages;
  assert.match((next[1] as { content: string }).content, /compacted\. Its summary:\nSUMMARY: six asks answered\./);
  assert.equal((next.at(-1) as { content: string }).content, 'New ask');
  assert.ok(!JSON.stringify(next).includes('Earlier ask 3'));
});

test('a manual /compact only compacts; errors carry their status', async () => {
  const file = path.join(dir, 'manual.json');
  fs.writeFileSync(file, JSON.stringify({ id: 'loop-m', updatedAt: 1, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' }] }));
  const s = await fakeServer([{ plain: true, text: 'short summary' }, { status: 402 }]);
  let n = 0;
  const r = await runLoop({ ...base(s.url, 'manual'), onCompact: () => n++ }, '/compact', 'loop-m');
  assert.equal(r.steps, 0);
  assert.equal(n, 1);
  await assert.rejects(askOnce({ baseUrl: s.url, model: 'm' }, 'sys', 'hi'), (e) => e instanceof LoopHttpError && e.status === 402);
  await s.close();
});

test('ownLoop: the setting, the env switch, and Claude Code missing', async () => {
  const { engineOf, ownLoop } = await import('./providers.ts');
  const p = (kind: 'openrouter' | 'codex' | 'ollama', loop?: boolean) => ({ id: kind, kind, name: kind, models: [], ...(loop ? { loop } : {}) });
  const saved = { own: process.env.TASKDESK_OWN_LOOP, claude: process.env.TASKDESK_CLAUDE };
  try {
    process.env.TASKDESK_CLAUDE = process.execPath; // "installed"
    delete process.env.TASKDESK_OWN_LOOP;
    assert.equal(engineOf(p('openrouter')), 'claude');
    assert.equal(engineOf(p('openrouter', true)), 'loop');
    assert.equal(engineOf(p('codex', true)), 'codex');
    process.env.TASKDESK_CLAUDE = path.join(dir, 'no-claude'); // not installed: the loop by itself
    assert.equal(engineOf(p('openrouter')), 'loop');
    assert.equal(engineOf(p('codex')), 'codex');
    process.env.TASKDESK_CLAUDE = process.execPath;
    process.env.TASKDESK_OWN_LOOP = '1';
    assert.equal(engineOf(p('ollama')), 'loop');
    process.env.TASKDESK_OWN_LOOP = '0';
    assert.equal(ownLoop(p('ollama', true)), false);
  } finally {
    if (saved.own === undefined) delete process.env.TASKDESK_OWN_LOOP;
    else process.env.TASKDESK_OWN_LOOP = saved.own;
    if (saved.claude === undefined) delete process.env.TASKDESK_CLAUDE;
    else process.env.TASKDESK_CLAUDE = saved.claude;
  }
});

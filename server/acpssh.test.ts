// An ACP agent (provider kind `acp`, here Kiro) on an SSH place (places.ts remoteAgent): the agent runs there in the
// task's folder, and its Taskdesk tools come back through SSH's reverse forward to a unix socket there. A fake `ssh`
// on the PATH runs the script with bash and makes the forward (the socket proxies to the service's port), so the whole
// path runs: the agent's bridge (node there) calls Taskdesk's MCP endpoint with the task's token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-acp-ssh-'));
const data = path.join(dir, 'data');
const log = path.join(dir, 'log');
const work = path.join(dir, 'work');
const bin = path.join(dir, 'bin');
const remoteBin = path.join(dir, '.local', 'bin');
for (const d of [data, log, work, bin, remoteBin]) fs.mkdirSync(d, { recursive: true });
process.env.TASKDESK_DATA = data;
process.env.HOME = dir;
process.env.TASKDESK_ACCOUNT_USAGE = 'off';
delete process.env.TASKDESK_MODE;

// A small stand-in for Taskdesk's MCP endpoint: it notes each call with its token, as the service's handler checks it.
const seen: { url: string; token: string | undefined; body: string }[] = [];
const mcp = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url ?? '', token: req.headers['x-taskdesk-token'] as string | undefined, body });
    const id = (JSON.parse(body) as { id: number }).id;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'ask_user' }] } }));
  });
});
await new Promise<void>((r) => mcp.listen(0, '127.0.0.1', () => r()));
process.env.TASKDESK_PORT = String((mcp.address() as { port: number }).port);

// The fake ssh: options up to the host, then the script. `-R <socket>:127.0.0.1:<port>` becomes a unix socket that
// proxies to that port (like sshd's streamlocal forward). The script runs with bash, stdio passed through.
fs.writeFileSync(
  path.join(bin, 'ssh'),
  `#!${process.execPath}
const net = require('node:net');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const a = process.argv.slice(2);
let i = 0, fwd = null;
while (i < a.length && a[i].startsWith('-')) {
  if (a[i] === '-R') fwd = a[i + 1];
  i += ['-o', '-R'].includes(a[i]) ? 2 : 1;
}
const host = a[i], script = a[i + 1];
fs.appendFileSync(${JSON.stringify(path.join(log, 'ssh'))}, host + ' ' + (fwd ? 'R ' : '') + script.slice(0, 60) + '\\n');
let srv = null;
if (fwd) {
  const m = /^(.*):127\\.0\\.0\\.1:(\\d+)$/.exec(fwd);
  srv = net.createServer((c) => { const u = net.connect(Number(m[2]), '127.0.0.1'); c.pipe(u); u.pipe(c); c.on('error', () => {}); u.on('error', () => {}); });
  srv.listen(m[1]);
}
const go = () => {
  const c = spawn('bash', ['-c', script], { stdio: 'inherit' });
  c.on('exit', (code) => { if (srv) srv.close(); process.exit(code ?? 1); });
};
srv ? srv.on('listening', go) : go();
`,
  { mode: 0o755 },
);
process.env.PATH = `${bin}:${path.dirname(process.execPath)}:${process.env.PATH}`;

// The agent on the place (Kiro's `kiro-cli` in ~/.local/bin there): on session/new it starts the taskdesk bridge the
// way an agent does and lists its tools; the prompt's answer says how many it got.
fs.writeFileSync(
  path.join(remoteBin, 'kiro-cli'),
  `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const L = ${JSON.stringify(log)};
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let tools = -1;
fs.appendFileSync(L + '/agent', JSON.stringify({ cwd: process.cwd(), key: process.env.KIRO_API_KEY ?? null }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  else if (m.method === 'session/new') {
    fs.appendFileSync(L + '/sessions', JSON.stringify(m.params) + '\\n');
    const s = m.params.mcpServers.find((x) => x.name === 'taskdesk');
    const env = { ...process.env, ...Object.fromEntries(s.env.map((e) => [e.name, e.value])) };
    const b = spawn(s.command, s.args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
    b.stdout.once('data', (d) => {
      tools = JSON.parse(String(d)).result.tools.length;
      b.stdin.end();
      out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'remote-1' } });
    });
    b.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\\n');
  } else if (m.method === 'session/prompt') {
    const text = (m.params.prompt || []).map((p) => p.text || '').join('');
    const answer = text.includes('Reply with the JSON object only') ? '{"action":"escalate","reason":"done"}' : 'Ran there with ' + tools + ' tools.';
    out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'remote-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer } } } });
    out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  } else if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, result: {} });
});
`,
  { mode: 0o755 },
);

fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ name: 'Sam' }));
fs.writeFileSync(path.join(data, 'providers.json'), JSON.stringify([{ id: 'kiro', kind: 'acp', agent: 'kiro', name: 'Kiro', models: [''] }]));
fs.writeFileSync(path.join(data, 'places.json'), JSON.stringify([{ id: 'box', name: 'Box', ssh: 'box.example.com', home: dir }]));

const store = await import('./store.ts');
const { send } = await import('./runner.ts');
const { issuedMcpToken } = await import('./authz.ts');
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

test('an ACP agent on an SSH place runs there, in the folder there, with its Taskdesk tools through the forwarded socket', async () => {
  const t = store.createTask({ prompt: 'fix it', cwd: work, model: '', provider: 'kiro', place: 'box' });
  await send(t.id, 'hello', 'continue', 'person');
  await until('the turn ended', () => !store.getTask(t.id)?.busy && store.getEvents(t.id).some((e) => e.kind === 'assistant' && e.text.includes('Ran there')), 20_000, {
    detail: () => JSON.stringify(store.getEvents(t.id).map((e) => [e.kind, (e as { text?: string }).text?.slice(0, 200)])) + (fs.existsSync(path.join(log, 'ssh')) ? fs.readFileSync(path.join(log, 'ssh'), 'utf8') : ''),
  });
  assert.ok(store.getEvents(t.id).some((e) => e.kind === 'assistant' && e.text.includes('Ran there with 1 tools.')));
  // Over SSH with the forward, and the session's folder is the one there.
  assert.match(fs.readFileSync(path.join(log, 'ssh'), 'utf8'), /^box\.example\.com R cd /m);
  const sess = JSON.parse(fs.readFileSync(path.join(log, 'sessions'), 'utf8').trim().split('\n')[0]) as { cwd: string; mcpServers: { command: string; env: { name: string; value: string }[] }[] };
  assert.equal(sess.cwd, work);
  // The bridge is `node` there and goes through the socket, always with the task's token.
  const tk = sess.mcpServers.find((s) => s.env.some((e) => e.name === 'TASKDESK_MCP_SOCKET'));
  assert.equal(tk?.command, 'node');
  assert.equal(seen[0]?.url, `/mcp/${t.id}`);
  assert.equal(seen[0]?.token, issuedMcpToken(t.id));
  assert.ok(seen[0]?.token);
  // The socket is gone when the turn's SSH ended.
  await until('socket removed', () => !fs.readdirSync(path.join(dir, '.taskdesk-mirror', 'sock')).length, 5000);
});

// Cua Driver on a Windows PC (cuadriver.cjs): which release, the checks before the installer runs, its command line,
// the daily rhythm, the switches, and a whole install and update against a fake GitHub and a fake installer. Runs on
// Linux and in the Windows CI job (the platform is passed in; nothing here runs PowerShell).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const c = require('./cuadriver.cjs');

const DAY = 24 * 3600_000;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const rel = (tag, daysAgo, extra = {}) => ({ tag_name: tag, published_at: new Date(NOW - daysAgo * DAY).toISOString(), prerelease: true, draft: false, assets: [], ...extra });

test('release: the newest stable one out for 3 days, newer than the installed one; the tag decides, not the prerelease flag', () => {
  const list = [rel('cua-driver-rs-v0.73.3', 0.5), rel('cua-driver-rs-v0.73.0', 7), rel('cua-driver-rs-v0.72.0', 8), rel('nightly-cua-driver-rs-v0.74.0', 9), rel('cua-driver-v9.0.0', 9), rel('cua-driver-rs-v0.80.0', 9, { draft: true })];
  assert.equal(c.pickRelease(list, null, NOW)?.version, '0.73.0', 'a first install takes the newest old-enough one');
  assert.equal(c.pickRelease(list, '0.72.0', NOW)?.version, '0.73.0');
  assert.equal(c.pickRelease(list, '0.73.0', NOW), null, 'nothing newer is old enough');
  assert.equal(c.pickRelease(list, '0.74.0', NOW), null, 'never back');
  assert.equal(c.pickRelease(list, 'garbage', NOW), null);
  assert.equal(c.pickRelease('nope', null, NOW), null);
  assert.equal(c.pickRelease([rel('cua-driver-rs-v0.73.3', 3)], '0.72.0', NOW)?.version, '0.73.3', 'exactly 3 days counts');
});

test('versions and checksum files', () => {
  assert.equal(c.versionOf('cua-driver 0.72.0\n'), '0.72.0');
  assert.equal(c.versionOf(''), null);
  assert.ok(c.newer('0.10.0', '0.9.9'));
  assert.ok(!c.newer('0.9.9', '0.10.0'));
  const sums = c.parseSums(`${'a'.repeat(64)}  install.ps1\r\n${'B'.repeat(64)} *cua.zip\n\`\`\`\nnot a line\n`);
  assert.equal(sums.get('install.ps1'), 'a'.repeat(64));
  assert.equal(sums.get('cua.zip'), 'b'.repeat(64));
  assert.equal(sums.size, 2);
});

const hex = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('the installer runs only when it matches SHA256SUMS and GitHub\'s digests', () => {
  const script = Buffer.from('Write-Host install');
  const sums = Buffer.from(`${hex(script)}  install.ps1\n${'0'.repeat(64)}  other.zip\n`);
  const scriptAsset = { name: 'install.ps1', digest: `sha256:${hex(script)}` };
  const sumsAsset = { name: 'SHA256SUMS', digest: `sha256:${hex(sums)}` };
  assert.equal(c.checkDownloads({ script, sums, scriptAsset, sumsAsset }), null);
  assert.equal(c.checkDownloads({ script, sums, scriptAsset: { name: 'install.ps1' }, sumsAsset: {} }), null, 'an older release without digests: SHA256SUMS still decides');
  assert.match(c.checkDownloads({ script: Buffer.from('evil'), sums, scriptAsset: {}, sumsAsset }), /does not match SHA256SUMS/);
  assert.match(c.checkDownloads({ script, sums: Buffer.from(`${'0'.repeat(64)}  other.zip\n`), scriptAsset, sumsAsset: {} }), /not in the release/);
  assert.match(c.checkDownloads({ script, sums, scriptAsset: { digest: `sha256:${'1'.repeat(64)}` }, sumsAsset }), /GitHub's digest/);
  assert.match(c.checkDownloads({ script, sums, scriptAsset, sumsAsset: { digest: `sha256:${'1'.repeat(64)}` } }), /SHA256SUMS does not match/);
});

test('the installer\'s command: Windows PowerShell by its full path, pinned, no UAC, no other changes', () => {
  const cmd = c.installCommand('C:\\Temp\\x\\install.ps1', '0.73.0', { SystemRoot: 'C:\\Windows' });
  assert.equal(cmd.bin, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(cmd.args.slice(0, 6), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\Temp\\x\\install.ps1']);
  for (const a of ['-NoAutoStart', '-NoConnect', '-NoTest', '-NoPathUpdate']) assert.ok(cmd.args.includes(a), a);
  assert.equal(cmd.args[cmd.args.indexOf('-Release') + 1], '0.73.0');
  assert.equal(cmd.env.CUA_DRIVER_RS_VERSION, '0.73.0');
  assert.equal(cmd.env.CUA_DRIVER_RS_TELEMETRY_ENABLED, '0');
  assert.equal(c.windowsBin({ LOCALAPPDATA: 'C:\\Users\\ann\\AppData\\Local' }), 'C:\\Users\\ann\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe');
  assert.equal(c.windowsBin({}), null);
});

test('switches and the daily rhythm', () => {
  assert.deepEqual(c.wanted({}), { on: true, install: true, update: true });
  assert.deepEqual(c.wanted({ TASKDESK_CUA_UPDATE: '0' }), { on: true, install: true, update: false });
  assert.deepEqual(c.wanted({ TASKDESK_CUA: '0' }), { on: false, install: false, update: false });
  assert.ok(c.due({}, NOW));
  assert.ok(!c.due({ checked: NOW - DAY + 1000 }, NOW));
  assert.ok(c.due({ checked: NOW - DAY }, NOW));
  assert.ok(c.due({ checked: NOW + DAY }, NOW), 'a clock set back does not stop it for long');
});

test('find: the installed .exe on Windows, a cua-driver on the PATH or in ~/.local/bin on Linux, nothing when off', () => {
  const env = { LOCALAPPDATA: 'C:\\L' };
  const exe = c.windowsBin(env);
  assert.equal(c.find({ platform: 'windows', env, exists: (p) => p === exe }), exe);
  assert.equal(c.find({ platform: 'windows', env, exists: () => false }), null);
  assert.equal(c.find({ platform: 'windows', env: { ...env, TASKDESK_CUA: '0' }, exists: () => true }), null);
  assert.equal(c.find({ platform: 'linux', env: { PATH: '/usr/bin:/opt/x' }, home: '/home/ann', exists: (p) => p === '/opt/x/cua-driver' }), '/opt/x/cua-driver');
  assert.equal(c.find({ platform: 'linux', env: { PATH: '/usr/bin' }, home: '/home/ann', exists: (p) => p === '/home/ann/.local/bin/cua-driver' }), '/home/ann/.local/bin/cua-driver');
  assert.equal(c.find({ platform: 'mac', env: {}, exists: () => true }), null, 'a Mac keeps its own (install.sh)');
});

/** A fake GitHub with one release and a fake installer that "installs" by writing the version. */
function world({ tamper = false, releases } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-cua-'));
  const env = { LOCALAPPDATA: dir, SystemRoot: 'C:\\Windows' };
  const exe = c.windowsBin(env);
  let installed = null;
  const script = Buffer.from('# install.ps1');
  const sums = Buffer.from(`${hex(script)}  install.ps1\n`);
  const list = releases ?? [rel('cua-driver-rs-v0.73.0', 5, { assets: [{ name: 'install.ps1', browser_download_url: 'https://x/install.ps1', digest: `sha256:${hex(script)}` }, { name: 'SHA256SUMS', browser_download_url: 'https://x/SHA256SUMS' }] })];
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(url);
    const body = url.includes('api.github.com') ? JSON.stringify(list) : url.endsWith('install.ps1') ? (tamper ? Buffer.from('evil') : script) : sums;
    return { ok: true, status: 200, json: async () => JSON.parse(body), arrayBuffer: async () => Buffer.from(body) };
  };
  const ran = [];
  const run = async (bin, args, opts) => {
    ran.push({ bin, args, env: opts.env });
    if (args[0] === '--version') return installed ? { code: 0, out: `cua-driver ${installed}\n` } : { code: 1, out: '' };
    // The installer: the checked file is there while it runs.
    assert.equal(fs.readFileSync(args[args.indexOf('-File') + 1]).toString(), script.toString());
    installed = args[args.indexOf('-Release') + 1];
    return { code: 0, out: 'done' };
  };
  const exists = (p) => p === exe && !!installed;
  const logs = [];
  let changed = 0;
  let clock = NOW;
  const keeper = c.createKeeper({ platform: 'windows', env, stateFile: path.join(dir, 'state.json'), tmpRoot: dir, fetchImpl, run, exists, log: (m) => logs.push(m), onChange: () => changed++, now: () => clock });
  return { keeper, dir, fetched, ran, logs, get changed() { return changed; }, setInstalled: (v) => (installed = v), get installed() { return installed; }, tick: (ms) => (clock += ms) };
}

test('a PC without the driver gets it, checked and pinned; the agent hears of it', async () => {
  const w = world();
  assert.equal(w.keeper.path(), null);
  const r = await w.keeper.check();
  assert.deepEqual(r, { did: 'installed', version: '0.73.0' });
  assert.ok(w.keeper.path()?.endsWith('cua-driver.exe'));
  assert.equal(w.changed, 1);
  const inst = w.ran.find((x) => x.args.includes('-File'));
  assert.equal(inst.env.CUA_DRIVER_RS_VERSION, '0.73.0');
  assert.deepEqual(fs.readdirSync(w.dir).filter((f) => f.startsWith('taskdesk-cua-')), [], 'the downloaded installer is gone');
  // The same day: nothing more.
  w.fetched.length = 0;
  assert.equal((await w.keeper.check()).did, 'nothing');
  assert.equal(w.fetched.length, 0);
});

test('a tampered installer never runs; the next try is the next day', async () => {
  const w = world({ tamper: true });
  const r = await w.keeper.check();
  assert.equal(r.did, 'failed');
  assert.match(r.error, /does not match SHA256SUMS/);
  assert.equal(w.installed, null);
  assert.ok(!w.ran.some((x) => x.args.includes('-File')));
  assert.equal((await w.keeper.check()).did, 'nothing', 'no retry within the day');
  w.tick(DAY);
  assert.equal((await w.keeper.check()).did, 'failed', 'tried again the next day');
});

test('updates once a day to a newer release; TASKDESK_CUA_UPDATE=0 keeps the installed one', async () => {
  const w = world();
  w.setInstalled('0.72.0');
  assert.deepEqual(await w.keeper.check(), { did: 'updated', version: '0.73.0' });
  w.tick(DAY);
  assert.deepEqual(await w.keeper.check(), { did: 'nothing', version: '0.73.0' }, 'up to date');

  const off = world();
  off.setInstalled('0.72.0');
  const env = { LOCALAPPDATA: off.dir, TASKDESK_CUA_UPDATE: '0' };
  const k = c.createKeeper({ platform: 'windows', env, stateFile: path.join(off.dir, 's.json'), fetchImpl: async () => assert.fail('no network'), run: async () => ({ code: 0, out: 'cua-driver 0.72.0' }), exists: () => true, now: () => NOW });
  assert.deepEqual(await k.check(), { did: 'nothing', version: '0.72.0' });
  const none = c.createKeeper({ platform: 'windows', env: { LOCALAPPDATA: off.dir, TASKDESK_CUA: '0' }, stateFile: path.join(off.dir, 'n.json'), fetchImpl: async () => assert.fail('no network'), run: async () => assert.fail('nothing runs'), now: () => NOW });
  assert.deepEqual(await none.check(), { did: 'nothing' });
  assert.equal(none.path(), null);
});

test('Linux: nothing is installed', async () => {
  const k = c.createKeeper({ platform: 'linux', env: { PATH: '' }, stateFile: '/nonexistent/x.json', fetchImpl: async () => assert.fail('no network'), run: async () => assert.fail('nothing runs') });
  assert.deepEqual(await k.check(), { did: 'nothing' });
});

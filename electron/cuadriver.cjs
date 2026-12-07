// Cua Driver (github.com/trycua/cua) on a Windows PC, kept by the desktop app, so the server's agents can use the PC's
// apps in the background (`cua_pc`), as they use a Mac's through `cua_mac` (there scripts/install.sh and
// scripts/cua-maintain.sh keep it). Started by main.cjs while the app shows a Taskdesk server (computeragent.cjs).
//
//   - Missing: installed. Present: once a day, updated to the newest stable release (`cua-driver-rs-v<x.y.z>`, the
//     tag decides: trycua marks every release as a prerelease on GitHub) that is out for 3 days (the repo's
//     supply-chain rule), never an older one.
//   - How: the release's own install.ps1 of exactly that version (pinned with CUA_DRIVER_RS_VERSION and -Release),
//     downloaded to a file and checked against the release's SHA256SUMS and GitHub's digest before it runs; it checks
//     the driver's zip against SHA256SUMS and its Authenticode signature itself. No admin, no UAC prompt
//     (-NoAutoStart: a bare `cua-driver mcp` owns its runtime on Windows, no daemon needed), no change to other
//     agents' settings (-NoConnect), no PATH change (-NoPathUpdate: Taskdesk starts it by its full path), no test run.
//   - Quiet: never blocks the app, never asks; one line per step in the app's log. A failed try is tried again the
//     next day. TASKDESK_CUA=0: nothing (no install, no computer use); TASKDESK_CUA_UPDATE=0: no updates (as on a Mac).
//
// Linux desktops: nothing is installed (no signed Linux installer we can run unattended); a `cua-driver` the person
// installed themselves is found and offered all the same (`find`). Pure parts are exported for cuadriver.test.cjs.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const DAY = 24 * 3600_000;
/** A release is used only once it is out this long (pnpm's minimumReleaseAge, Dependabot's cooldown). */
const MIN_AGE_MS = 3 * DAY;
const RELEASES = 'https://api.github.com/repos/trycua/cua/releases?per_page=100';
const INSTALL_TIMEOUT_MS = 10 * 60_000;

const parse = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim())?.slice(1).map(Number) ?? null;
/** a > b (x.y.z). */
function newer(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * The release to install: the newest stable one out for 3 days, newer than `installed` (none installed: the newest
 * such one), or null. The same rule as scripts/cua-update.mjs on a Mac: no check of GitHub's prerelease flag (trycua
 * sets it on every cua-driver-rs release), the tag tells stable (`cua-driver-rs-v1.2.3`) from nightly.
 */
function pickRelease(releases, installed, now = Date.now()) {
  if (!Array.isArray(releases)) return null;
  if (installed != null && !parse(installed)) return null;
  let best = null;
  for (const r of releases) {
    const v = /^cua-driver-rs-v(\d+\.\d+\.\d+)$/.exec(r?.tag_name ?? '')?.[1];
    if (!v || r.draft) continue;
    const at = Date.parse(r.published_at ?? '');
    if (!Number.isFinite(at) || now - at < MIN_AGE_MS) continue;
    if (installed != null && !newer(v, installed)) continue;
    if (!best || newer(v, best.version)) best = { version: v, release: r };
  }
  return best;
}

/** The version in `cua-driver --version`'s output ("cua-driver 0.72.0"), or null. */
const versionOf = (out) => /(\d+\.\d+\.\d+)/.exec(String(out ?? ''))?.[1] ?? null;

/** SHA256SUMS ("<hex>  <name>" lines; also the older checksums.txt inside a Markdown fence) as name → hex. */
function parseSums(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(\S+)\s*$/i.exec(line.trim());
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
/** GitHub's own digest of an asset ("sha256:<hex>"), or null when the release has none. */
const digestOf = (asset) => /^sha256:([a-f0-9]{64})$/i.exec(asset?.digest ?? '')?.[1].toLowerCase() ?? null;

/**
 * Why these downloads must not run, or null: install.ps1 must be listed in SHA256SUMS with its exact hash, and both
 * files must match GitHub's digest of the asset where the release has one.
 */
function checkDownloads({ script, sums, scriptAsset, sumsAsset }) {
  const want = parseSums(sums.toString('utf8')).get('install.ps1');
  if (!want) return 'install.ps1 is not in the release\'s SHA256SUMS';
  if (sha256(script) !== want) return 'install.ps1 does not match SHA256SUMS';
  const d1 = digestOf(scriptAsset);
  if (d1 && sha256(script) !== d1) return 'install.ps1 does not match GitHub\'s digest';
  const d2 = digestOf(sumsAsset);
  if (d2 && sha256(sums) !== d2) return 'SHA256SUMS does not match GitHub\'s digest';
  return null;
}

/** Where install.ps1 puts the driver (its visible bin folder, a junction to the current release), or null. */
function windowsBin(env = process.env) {
  return env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe') : null;
}

/** Windows PowerShell by its full path (always there on Windows 10 and 11): no program of the PATH stands in for it. */
function powershellPath(env = process.env) {
  return path.win32.join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** The installer's command line: exactly this version, nothing but the driver's own files. */
function installCommand(script, version, env = process.env) {
  return {
    bin: powershellPath(env),
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Release', version, '-NoAutoStart', '-NoConnect', '-NoTest', '-NoPathUpdate'],
    env: { CUA_DRIVER_RS_VERSION: version, CUA_DRIVER_NO_CONNECT: '1', CUA_DRIVER_NO_TEST: '1', ...TELEMETRY_OFF },
  };
}

/** Cua Driver sends no telemetry from Taskdesk's runs (as private.ts does on a Mac). */
const TELEMETRY_OFF = { CUA_DRIVER_RS_TELEMETRY_ENABLED: '0', DO_NOT_TRACK: '1' };

/** What the person turned off: TASKDESK_CUA=0 everything, TASKDESK_CUA_UPDATE=0 the updates. */
function wanted(env = process.env) {
  const on = env.TASKDESK_CUA !== '0';
  return { on, install: on, update: on && env.TASKDESK_CUA_UPDATE !== '0' };
}

/** A check is due once a day (from the last try, failed or not). */
const due = (state, now = Date.now()) => !(Number(state?.checked) > 0) || now - Number(state.checked) >= DAY || Number(state.checked) > now;

/** The driver here: Windows its installed .exe; Linux a `cua-driver` on the PATH or in ~/.local/bin. null when none. */
function find({ platform, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (!wanted(env).on) return null;
  if (platform === 'windows') {
    const p = windowsBin(env);
    return p && exists(p) ? p : null;
  }
  if (platform !== 'linux') return null;
  for (const dir of [...String(env.PATH || '').split(':').filter(Boolean), path.posix.join(home, '.local', 'bin')]) {
    const p = path.posix.join(dir, 'cua-driver');
    if (exists(p)) return p;
  }
  return null;
}

function runFile(bin, args, { env, timeout }) {
  return new Promise((resolve) => {
    execFile(bin, args, { env: { ...process.env, ...env }, timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : null) : 0, out: `${stdout || ''}${stderr || ''}`, error: err && typeof err.code !== 'number' ? err.message : null });
    });
  });
}

async function download(fetchImpl, url) {
  const res = await fetchImpl(url, { redirect: 'follow', headers: { 'user-agent': 'taskdesk-desktop' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Keeps the driver on this computer. `onChange` after an install or update (the computer agent then tells the server
 * at once). Everything is injectable for the tests.
 */
function createKeeper({ platform, env = process.env, stateFile, tmpRoot = os.tmpdir(), fetchImpl = globalThis.fetch, run = runFile, exists = fs.existsSync, log = () => {}, onChange = () => {}, now = Date.now, firstAfter = 60_000, every = 3600_000 } = {}) {
  let busy = null;
  let timer = null;
  let first = null;
  const readState = () => {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
    } catch {
      return {};
    }
  };
  const writeState = (s) => {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(s));
    } catch {
      // next time
    }
  };
  const bin = () => find({ platform, env, exists });

  async function installedVersion(p) {
    const r = await run(p, ['--version'], { env: TELEMETRY_OFF, timeout: 20_000 });
    return r.code === 0 ? versionOf(r.out) : null;
  }

  async function checkNow() {
    const want = wanted(env);
    if (platform !== 'windows' || !want.install) return { did: 'nothing' };
    const have = bin();
    const version = have ? await installedVersion(have) : null;
    const state = readState();
    // Installed but unreadable (a broken install): install again like a missing one.
    if (have && version && (!want.update || !due(state, now()))) return { did: 'nothing', version };
    // Missing (or broken): at once, but after a failed try only the next day.
    if (!version && state.failed && !due(state, now())) return { did: 'nothing' };
    writeState({ ...state, checked: now() });
    const res = await fetchImpl(RELEASES, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'taskdesk-desktop' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`GitHub releases: HTTP ${res.status}`);
    const pick = pickRelease(await res.json(), version, now());
    if (!pick) return { did: 'nothing', version };
    const assets = Array.isArray(pick.release.assets) ? pick.release.assets : [];
    const scriptAsset = assets.find((x) => x?.name === 'install.ps1');
    const sumsAsset = assets.find((x) => x?.name === 'SHA256SUMS');
    if (!scriptAsset || !sumsAsset) throw new Error(`${pick.version} has no install.ps1 or SHA256SUMS`);
    log(`${version ? `updating ${version} →` : 'installing'} ${pick.version}`);
    const [script, sums] = await Promise.all([download(fetchImpl, scriptAsset.browser_download_url), download(fetchImpl, sumsAsset.browser_download_url)]);
    const bad = checkDownloads({ script, sums, scriptAsset, sumsAsset });
    if (bad) throw new Error(`refused: ${bad}`);
    // A folder of its own for the checked file; nothing else in it runs.
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'taskdesk-cua-'));
    try {
      const file = path.join(dir, 'install.ps1');
      fs.writeFileSync(file, script);
      const cmd = installCommand(file, pick.version, env);
      const r = await run(cmd.bin, cmd.args, { env: cmd.env, timeout: INSTALL_TIMEOUT_MS });
      if (r.code !== 0) throw new Error(`installer exit ${r.code ?? 'none'}${r.error ? ` (${r.error})` : ''}: ${String(r.out).trim().split(/\r?\n/).slice(-3).join(' | ')}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const now2 = bin();
    const got = now2 ? await installedVersion(now2) : null;
    if (got !== pick.version) throw new Error(`installed, but cua-driver reports ${got ?? 'nothing'} instead of ${pick.version}`);
    writeState({ checked: now(), version: got });
    log(`ready: ${got}`);
    onChange();
    return { did: version ? 'updated' : 'installed', version: got };
  }

  /** One check (never two at once); errors go to the log, never further. */
  function check() {
    busy ??= checkNow()
      .catch((e) => {
        const s = readState();
        writeState({ ...s, failed: true });
        log(`failed: ${e?.message || e} (trying again tomorrow)`);
        return { did: 'failed', error: String(e?.message || e) };
      })
      .finally(() => (busy = null));
    return busy;
  }

  return {
    check,
    /** The driver's path when it is there (and not turned off), else null. */
    path: bin,
    start() {
      if (platform !== 'windows' || !wanted(env).install || timer || first) return;
      first = setTimeout(() => void check(), firstAfter);
      first.unref?.();
      timer = setInterval(() => void check(), every);
      timer.unref?.();
    },
    stop() {
      clearTimeout(first);
      clearInterval(timer);
      first = timer = null;
    },
  };
}

module.exports = { MIN_AGE_MS, newer, pickRelease, versionOf, parseSums, checkDownloads, windowsBin, powershellPath, installCommand, wanted, due, find, createKeeper, TELEMETRY_OFF };

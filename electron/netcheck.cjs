// Is this computer offline, or only the Taskdesk server? A browser's "online" flag (and Electron's net.isOnline) only
// says that some network interface is up: a Wi-Fi without internet, a hotel sign-in page or a broken DNS all count as
// online. So when the server does not answer, the desktop app looks for itself, the way operating systems do:
//   network  an interface is up (net.isOnline)
//   dns      the configured DNS servers answer a query (c-ares, not the OS cache, which answers from memory offline)
//   internet an HTTP request to a connectivity check page returns its empty 204 (a sign-in page answers with something
//            else, which is how macOS, Windows, Android and ChromeOS find captive portals)
//   ping     ICMP to 1.1.1.1 (by IP, so it works without DNS; some networks block it, so it only decides with the rest)
//   server   the Taskdesk server answers
// It runs only while the server does not answer (web/App.tsx asks through preload's netCheck, main.cjs for its offline
// page), at most every few seconds, and sends nothing but these requests. Tests: netcheck.test.cjs.

const CHECK_HOST = 'connectivitycheck.gstatic.com';
const CHECK_URL = `http://${CHECK_HOST}/generate_204`;
const PING_IP = '1.1.1.1';
const TIMEOUT_MS = 3000;

/** The verdict from the results (true / false / null = not run). Pure. */
function verdictOf({ network, dns, internet, ping, server }) {
  if (server === true) return 'ok';
  if (network === false) return 'offline';
  if (internet === 'portal') return 'portal';
  // The HTTP check needs a name, so a DNS failure fails it too: ping by IP tells a dead DNS from a dead line.
  if (dns === false && ping === true) return 'dns';
  if (internet === true || ping === true) return 'server';
  return 'nointernet';
}

const TITLES = {
  ok: 'Connected',
  offline: 'You are offline',
  nointernet: 'No internet',
  dns: 'DNS does not work',
  portal: 'This Wi-Fi wants you to sign in',
  server: 'Can’t reach the Taskdesk server',
};

const HINTS = {
  ok: '',
  offline: 'No network is connected.',
  nointernet: 'You are on a network, but it does not reach the internet.',
  dns: 'The internet answers, but names do not resolve. Try another network or DNS server.',
  portal: 'Open a web page in your browser to sign in to this network.',
  server: 'Your internet works. Check that Tailscale (or the Taskdesk network) is connected.',
};

/** What the person reads: title, hint and one row per check. Pure. */
function reportOf(results, at = Date.now()) {
  const verdict = verdictOf(results);
  const mark = (v) => (v === true ? 'ok' : v === false || v === 'portal' ? 'fail' : 'skip');
  return {
    verdict,
    title: TITLES[verdict],
    hint: HINTS[verdict],
    at,
    checks: [
      { id: 'network', label: 'Network', state: mark(results.network) },
      { id: 'dns', label: 'DNS', state: mark(results.dns) },
      { id: 'internet', label: 'Internet', state: mark(results.internet) },
      { id: 'ping', label: 'Ping', state: mark(results.ping) },
      { id: 'server', label: 'Server', state: mark(results.server) },
    ],
  };
}

function timeout(promise, ms, value) {
  let t;
  return Promise.race([promise, new Promise((r) => (t = setTimeout(() => r(value), ms)))]).finally(() => clearTimeout(t));
}

async function checkDns(dns = require('node:dns')) {
  const resolver = new dns.promises.Resolver({ timeout: TIMEOUT_MS - 500, tries: 1 });
  try {
    const a = await timeout(resolver.resolve4(CHECK_HOST), TIMEOUT_MS, null);
    return Array.isArray(a) && a.length > 0;
  } catch {
    return false;
  }
}

/** true: the 204 came; 'portal': something else answered (a sign-in page); false: nothing. */
async function checkInternet(fetchFn = fetch) {
  try {
    const res = await fetchFn(CHECK_URL, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.status === 204 ? true : 'portal';
  } catch {
    return false;
  }
}

/** The ping command for this platform (macOS -t and Linux -W are seconds, Windows -w milliseconds). Pure. */
function pingArgs(platform = process.platform) {
  if (platform === 'win32') return ['ping', ['-n', '1', '-w', '2000', PING_IP]];
  if (platform === 'darwin') return ['/sbin/ping', ['-c', '1', '-t', '2', PING_IP]];
  return ['ping', ['-c', '1', '-W', '2', PING_IP]];
}

function checkPing(execFile = require('node:child_process').execFile, platform = process.platform) {
  const [cmd, args] = pingArgs(platform);
  return timeout(
    new Promise((resolve) => {
      try {
        execFile(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true }, (err) => resolve(!err));
      } catch {
        resolve(null);
      }
    }),
    TIMEOUT_MS + 500,
    false,
  );
}

/** Run every check at once (about 3 s at most). `server`: a function that resolves true when the server answers. */
async function runChecks({ online, server, dnsCheck = checkDns, internetCheck = checkInternet, pingCheck = checkPing } = {}) {
  const network = typeof online === 'function' ? online() : online;
  if (network === false) return reportOf({ network: false, dns: null, internet: null, ping: null, server: false });
  const [dns, internet, ping, srv] = await Promise.all([
    dnsCheck(),
    internetCheck(),
    pingCheck(),
    server ? timeout(Promise.resolve().then(server).catch(() => false), TIMEOUT_MS + 500, false) : null,
  ]);
  return reportOf({ network: true, dns, internet, ping, server: srv });
}

module.exports = { CHECK_URL, PING_IP, verdictOf, reportOf, pingArgs, checkDns, checkInternet, checkPing, runChecks };

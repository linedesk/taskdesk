// Your Chrome over the Taskdesk network (docs/mesh.md, "Your Chrome and the other ways in"). The Taskdesk extension in
// the person's own Chrome connects to the server's /chromebridge. On Tailscale that is wss://<name>.ts.net/chromebridge.
// On the Taskdesk network Chrome cannot resolve the server's name, and the app's proxy (mesh.cjs) refuses every
// request without its per-start secret, which Chrome never has and must not get (with it, any page or program could act
// as the person on the whole API).
//
// So the app relays exactly the bridge, on a loopback port of its own (saved in server.json, `chromePort`, so the
// address the extension keeps stays the same): it takes only
//   - the WebSocket upgrade GET /chromebridge?token=… and
//   - POST /chromebridge/pair (the confirm page trades its one-time code for the token),
// each only with Origin chrome-extension://<id> (a web page cannot send that Origin, so no page can reach it), and
// forwards them to the proxy with the secret. Everything else answers 404. Both requests carry a secret of their own
// that the server checks (the bridge token, or the one-time code made by the person's click), as over Tailscale, where
// any program on the computer has the person's tailnet identity too. The secret never leaves the app.
const http = require('node:http');
const net = require('node:net');
const { HEADER } = require('./mesh.cjs');

const EXT_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/;
/** The header the app adds to its own page's /api/chromebridge requests: the relay's address, for the extension's config. */
const RELAY_HEADER = 'X-Taskdesk-Chrome-Relay';

/** The extension's address of the relay on `port`. */
const relayUrl = (port) => `ws://127.0.0.1:${port}/chromebridge`;

/** What the relay lets through (pure): 'ws' (the bridge's WebSocket), 'pair', or null. */
function kindOf({ method, url, headers }) {
  if (!EXT_ORIGIN.test(String(headers.origin || ''))) return null;
  let u;
  try {
    u = new URL(String(url || ''), 'http://relay');
  } catch {
    return null;
  }
  if (method === 'GET' && u.pathname === '/chromebridge' && String(headers.upgrade || '').toLowerCase() === 'websocket') return 'ws';
  if (method === 'POST' && u.pathname === '/chromebridge/pair' && !u.search) return 'pair';
  return null;
}

/** The headers for the proxy (pure): the request's own, without Host, cookies, the secret or Tailscale-*, plus the proxy's Host and the secret. */
function forwardHeaders(rawHeaders, proxyHost, secret) {
  const out = [];
  const secretName = HEADER.toLowerCase();
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const k = String(rawHeaders[i]).toLowerCase();
    if (k === 'host' || k === 'cookie' || k === secretName || k === RELAY_HEADER.toLowerCase() || k.startsWith('tailscale-')) continue;
    out.push([rawHeaders[i], rawHeaders[i + 1]]);
  }
  out.push(['Host', proxyHost], [HEADER, secret]);
  return out;
}

/** For session.webRequest.onBeforeSendHeaders: the relay's address on the app's own /api/chromebridge calls to the proxy, nothing else. */
function withRelay(requestHeaders, reqUrl, origin, port) {
  if (!port) return requestHeaders;
  try {
    const u = new URL(reqUrl);
    if (`${u.protocol}//${u.host}` !== origin || !u.pathname.startsWith('/api/chromebridge')) return requestHeaders;
  } catch {
    return requestHeaders;
  }
  return { ...requestHeaders, [RELAY_HEADER]: relayUrl(port) };
}

const refuse = (socket, status) => socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);

/**
 * The relay. `upstream()` names the proxy now ({port, secret}, or null while the network helper is down: 503).
 * Call listen(port) to start; resolves the port it listens on.
 */
function createRelay({ upstream, log = () => {} }) {
  const server = http.createServer((req, res) => {
    if (kindOf(req) !== 'pair') return void res.writeHead(404, { 'content-length': '0' }).end();
    const up = upstream();
    if (!up) return void res.writeHead(503, { 'content-length': '0' }).end();
    const headers = {};
    for (const [k, v] of forwardHeaders(req.rawHeaders, `127.0.0.1:${up.port}`, up.secret)) headers[k] = v;
    const fwd = http.request({ host: '127.0.0.1', port: up.port, method: 'POST', path: req.url, headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    fwd.on('error', (e) => {
      log(`pair: ${e.message}`);
      if (!res.headersSent) res.writeHead(502, { 'content-length': '0' });
      res.end();
    });
    req.pipe(fwd);
  });
  const open = new Set();
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    if (kindOf(req) !== 'ws') return refuse(socket, '404 Not Found');
    const up = upstream();
    if (!up) return refuse(socket, '503 Service Unavailable');
    const to = net.connect(up.port, '127.0.0.1', () => {
      const lines = [`GET ${req.url} HTTP/1.1`, ...forwardHeaders(req.rawHeaders, `127.0.0.1:${up.port}`, up.secret).map(([k, v]) => `${k}: ${v}`)];
      to.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head?.length) to.write(head);
      to.pipe(socket);
      socket.pipe(to);
    });
    const end = () => {
      to.destroy();
      socket.destroy();
    };
    to.on('error', (e) => {
      log(`bridge: ${e.message}`);
      end();
    });
    to.on('close', end);
    socket.on('close', end);
  });
  return {
    server,
    listen: (port) =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolve(server.address().port);
        });
      }),
    close: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
        for (const s of open) s.destroy();
      }),
  };
}

module.exports = { EXT_ORIGIN, RELAY_HEADER, relayUrl, kindOf, forwardHeaders, withRelay, createRelay };

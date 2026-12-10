// A connector's sign-in for a server reached through its Taskdesk network (docs/mesh.md). The server's name there
// resolves only in this app's own proxy, and a mesh-only server (the install script's default) has no other name a
// browser can open, so the provider cannot send the browser back to the server. Instead this app listens once on
// http://127.0.0.1:<free port>/oauth/cb (an RFC 8252 loopback redirect), the server starts the sign-in with that
// address (POST /api/logins/login { redirect }), and the address the browser comes back to goes to the server over the
// network (POST /api/logins/finish), where the person's kit checks the state and its PKCE verifier.
const http = require('node:http');

const CALLBACK_PATH = '/oauth/cb';
const CONNECTOR_NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const WAIT_MS = 15 * 60_000;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The page the browser shows at the end: how it went, in its title too. */
function resultPage(connector, ok, error) {
  const name = escapeHtml(connector);
  const title = ok ? `Signed in to ${name}` : `Sign-in to ${name} failed`;
  const detail = ok
    ? 'The connector is signed in. You can close this tab and go back to Taskdesk.'
    : `${escapeHtml(String(error || 'The sign-in did not finish.').slice(0, 200))} Start the sign-in again in Taskdesk.`;
  return `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font:14px -apple-system,system-ui,sans-serif;margin:2rem"><h1 style="font-size:18px">${title}</h1><p>${detail}</p></body>`;
}

/**
 * Listens once for one connector's sign-in. finish(address) hands the full address to the server and answers
 * { ok, error }; done(result) runs after it. Resolves { redirect, port, close }; closes itself after one answer or
 * WAIT_MS. Only Host 127.0.0.1:<port> (DNS rebinding), GET /oauth/cb with a state and a code or an error.
 */
function listen({ connector, finish, done, waitMs = WAIT_MS }) {
  if (!CONNECTOR_NAME.test(String(connector || ''))) return Promise.reject(new Error('No such connector.'));
  return new Promise((resolve, reject) => {
    let port = 0;
    let used = false;
    let timer = null;
    const text = (res, status, body) => res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(body);
    const srv = http.createServer(async (req, res) => {
      if (req.headers.host !== `127.0.0.1:${port}`) return text(res, 421, 'Wrong host.');
      const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      if (req.method !== 'GET' || u.pathname !== CALLBACK_PATH) return text(res, 404, 'Not found.');
      if (used) return text(res, 410, 'This sign-in is finished already. You can close this tab.');
      const q = u.searchParams;
      if (u.search.length > 8192 || !q.get('state') || (!q.get('code') && !q.get('error'))) return text(res, 400, 'This answer of the sign-in is incomplete. Start it again in Taskdesk.');
      used = true;
      let r;
      try {
        r = (await finish(`http://127.0.0.1:${port}${CALLBACK_PATH}${u.search}`)) || {};
      } catch (err) {
        r = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      const ok = r.ok === true;
      const error = ok ? '' : String(r.error || 'The sign-in did not finish.').slice(0, 200);
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
      res.end(resultPage(connector, ok, error));
      close();
      try {
        done?.({ name: connector, ok, error });
      } catch {
        // the window is gone: nothing to tell
      }
    });
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      srv.close();
      srv.closeAllConnections?.();
    }
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      srv.removeListener('error', reject);
      port = srv.address().port;
      timer = setTimeout(close, waitMs);
      timer.unref?.();
      resolve({ redirect: `http://127.0.0.1:${port}${CALLBACK_PATH}`, port, close });
    });
  });
}

module.exports = { CALLBACK_PATH, CONNECTOR_NAME, resultPage, listen };

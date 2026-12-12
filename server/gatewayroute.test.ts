// The person's connector gateway through Taskdesk's web port (gatewayroute.ts): the Taskdesk network's way in.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gatewayTarget, proxyGateway, singleGatewayPort } from './gatewayroute.ts';

const ports: Record<string, number> = { alice: 7391, bob: 7392 };
const multi = (person: string | null) => ({ person, multi: true, portOf: (id: string) => ports[id] });

test('only the caller\'s own gateway, only its two paths', () => {
  assert.deepEqual(gatewayTarget('/gateway/u/alice/mcp/linear', '', multi('alice')), { port: 7391, path: '/u/alice/mcp/linear' });
  assert.deepEqual(gatewayTarget('/gateway/u/alice/connectors', '?x=1', multi('alice')), { port: 7391, path: '/u/alice/connectors?x=1' });
  assert.equal(gatewayTarget('/gateway/u/bob/mcp/linear', '', multi('alice')), null, 'another person');
  assert.equal(gatewayTarget('/gateway/u/alice/mcp/linear', '', multi(null)), null, 'nobody known');
  assert.equal(gatewayTarget('/gateway/u/carol/connectors', '', multi('carol')), null, 'no gateway');
  assert.equal(gatewayTarget('/gateway/health', '', multi('alice')), null);
  assert.equal(gatewayTarget('/gateway/u/alice/../bob/connectors', '', multi('alice')), null);
  assert.equal(gatewayTarget('/gateway/u/alice/mcp/Linear/x', '', multi('alice')), null);
  const single = { person: null, multi: false, portOf: () => undefined, singlePort: 7400 };
  assert.deepEqual(gatewayTarget('/gateway/u/owner/mcp/exa', '', single), { port: 7400, path: '/u/owner/mcp/exa' });
  assert.equal(singleGatewayPort({ TASKDESK_KIT_GATEWAY_PORT: '7395' }), 7395);
  assert.equal(singleGatewayPort({}), 7391);
});

test('proxyGateway passes the bearer key and the body on, streams the answer, never cookies or the network secret', async () => {
  let seen: http.IncomingHttpHeaders = {};
  let body = '';
  const gw = http.createServer((req, res) => {
    seen = req.headers;
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
      res.end('data: two\n\n');
    });
  });
  await new Promise<void>((r) => gw.listen(0, '127.0.0.1', () => r()));
  const gport = (gw.address() as AddressInfo).port;
  const front = http.createServer((req, res) => proxyGateway(req, res, { port: gport, path: '/u/alice/mcp/linear' }));
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
  const fport = (front.address() as AddressInfo).port;
  try {
    const r = await fetch(`http://127.0.0.1:${fport}/gateway/u/alice/mcp/linear`, { method: 'POST', headers: { authorization: 'Bearer k', cookie: 'c=1', 'x-taskdesk-net': 's', 'tailscale-user-login': 'x' }, body: '{"jsonrpc":"2.0"}' });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'data: one\n\ndata: two\n\n');
    assert.equal(seen.authorization, 'Bearer k');
    assert.equal(seen.cookie, undefined);
    assert.equal(seen['x-taskdesk-net'], undefined);
    assert.equal(seen['tailscale-user-login'], undefined);
    assert.equal(seen.host, `127.0.0.1:${gport}`);
    assert.equal(body, '{"jsonrpc":"2.0"}');
  } finally {
    front.close();
    gw.close();
  }
  // The gateway down: a plain 502 with a sentence.
  const down = http.createServer((req, res) => proxyGateway(req, res, { port: gport, path: '/u/alice/connectors' }));
  await new Promise<void>((r) => down.listen(0, '127.0.0.1', () => r()));
  try {
    const r = await fetch(`http://127.0.0.1:${(down.address() as AddressInfo).port}/x`);
    assert.equal(r.status, 502);
  } finally {
    down.close();
  }
});

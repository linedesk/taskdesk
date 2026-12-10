// le_problem (scripts/server/lib.sh): what mesh.sh says when Let's Encrypt gave no certificate for the Taskdesk
// network's name. Its rate limit (5 certificates per name in 7 days, reached by reinstalls on the same IP) is named, with
// another name to install with; anything else keeps the usual hint, 443/tcp closed in front of the server (#1198).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server', 'lib.sh')

function problem(host, ip, log) {
  const r = spawnSync('bash', ['-c', `set -euo pipefail; . "${LIB}"; le_problem "$H" "$I" "$L"`], {
    env: { PATH: process.env.PATH, H: host, I: ip, L: log },
    encoding: 'utf8',
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

// Headscale's line for the limit: long, with the words well past the first 240 characters mesh.sh shows.
const RATE_LIMITED =
  'Dec 10 09:12:03 vps headscale[812]: 2026-12-10T09:12:03Z ERR ../../../go/pkg/mod/golang.org/x/crypto/acme/autocert/autocert.go:400 > ' +
  'error="acme: error: 429 :: POST :: https://acme-v02.api.letsencrypt.org/acme/new-order :: urn:ietf:params:acme:error:rateLimited :: ' +
  'too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s"'
const CLOSED_PORT =
  'Dec 10 09:12:03 vps headscale[812]: acme: authorization error for 192-0-2-10.sslip.io: 400 urn:ietf:params:acme:error:connection: Timeout during connect (likely firewall problem)'

test('a rate limit is named as one, with another name to install with', () => {
  const msg = problem('192-0-2-10.sslip.io', '192.0.2.10', RATE_LIMITED)
  assert.match(msg, /rate limit of 5 certificates per name in 7 days/)
  assert.match(msg, /TASKDESK_MESH_HOST=192\.0\.2\.10\.nip\.io/)
  assert.doesNotMatch(msg, /443\/tcp/)
})

test('the rate limit is found in any of the newest lines, not only the last one', () => {
  const msg = problem('192-0-2-10.sslip.io', '192.0.2.10', `${RATE_LIMITED}\nDec 10 09:12:04 vps headscale[812]: acme: retrying in 1m`)
  assert.match(msg, /rate limit/)
})

test('a name that already is <ip>.nip.io gets <ip>.sslip.io as the other one', () => {
  assert.match(problem('192.0.2.10.nip.io', '192.0.2.10', RATE_LIMITED), /TASKDESK_MESH_HOST=192\.0\.2\.10\.sslip\.io/)
})

test('without a public IPv4 the other name says where the address goes', () => {
  assert.match(problem('mesh.example.com', '', RATE_LIMITED), /TASKDESK_MESH_HOST=<public IPv4>\.nip\.io/)
})

test('a connection error, or no log at all, keeps the 443/tcp hint', () => {
  for (const log of [CLOSED_PORT, '']) {
    const msg = problem('192-0-2-10.sslip.io', '192.0.2.10', log)
    assert.match(msg, /Usually 443\/tcp is closed in front of this server/)
    assert.doesNotMatch(msg, /rate limit/)
  }
})

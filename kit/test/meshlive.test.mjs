// The Taskdesk network on this computer for the kit (lib/meshlive.mjs): the desktop app's live file, ssh through its
// forward, the gateway through its proxy. Tailscale hosts stay as they were. Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckmesh-')))
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = path.join(root, '.config', 'taskdesk')
const { appDir, readLive, sshDest, proxyHeaders, onMesh, meshGatewayBase } = await import('../lib/meshlive.mjs')
const { gatewayUrl } = await import('../lib/export.mjs')
const { gatewayHeaders } = await import('../lib/connectors.mjs')
const { sshRemote } = await import('../lib/memsync.mjs')
const { hasTailscale } = await import('../lib/gateway.mjs')
const appMesh = createRequire(import.meta.url)('../../electron/mesh.cjs')

const SECRET = 'ab'.repeat(32)
const live = { url: 'http://127.0.0.1:31000', secret: SECRET, ssh: '127.0.0.1:31022', name: 'taskdesk.mesh.internal' }

test('appDir is the desktop app\'s own folder on every platform', () => {
  assert.equal(appDir({ platform: 'darwin', home: '/Users/alice' }), '/Users/alice/Library/Application Support/Taskdesk')
  assert.equal(appDir({ platform: 'linux', home: '/home/alice', env: {} }), '/home/alice/.config/Taskdesk')
  assert.equal(appDir({ platform: 'linux', home: '/home/alice', env: { XDG_CONFIG_HOME: '/x' } }), '/x/Taskdesk')
  assert.equal(appDir({ platform: 'win32', home: 'C:\\Users\\alice', env: { APPDATA: 'C:\\Users\\alice\\AppData\\Roaming' } }), path.join('C:\\Users\\alice\\AppData\\Roaming', 'Taskdesk'))
})

test('readLive reads what the desktop app writes (electron/mesh.cjs writeLive), and refuses anything else', () => {
  const f = path.join(root, 'mesh-live.json')
  assert.equal(readLive({ file: f }), null, 'no app running')
  appMesh.writeLive(f, { ...live, chromePort: 41000 })
  assert.deepEqual(readLive({ file: f }), live)
  appMesh.writeLive(f, { url: live.url, secret: live.secret })
  assert.deepEqual(readLive({ file: f }), { ...live, ssh: '', name: '' }, 'an older app: proxy only')
  fs.writeFileSync(f, JSON.stringify({ url: 'http://example.com:80', secret: SECRET }))
  assert.equal(readLive({ file: f }), null, 'never a proxy beyond loopback')
  fs.writeFileSync(f, JSON.stringify({ ...live, ssh: '192.0.2.1:22; rm -rf /', name: 'x y' }))
  assert.deepEqual(readLive({ file: f }), { ...live, ssh: '', name: '' })
  fs.writeFileSync(f, 'nope')
  assert.equal(readLive({ file: f }), null)
})

test('ssh goes through the app\'s forward only for the server\'s network name', () => {
  assert.deepEqual(sshDest('td-alice@taskdesk.mesh.internal', live), ['-p', '31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal', '-o', 'StrictHostKeyChecking=accept-new', 'td-alice@127.0.0.1'])
  assert.deepEqual(sshDest('Taskdesk.Mesh.Internal', live), ['-p', '31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal', '-o', 'StrictHostKeyChecking=accept-new', '127.0.0.1'])
  assert.deepEqual(sshDest('root@myserver', live), ['root@myserver'], 'Tailscale or ~/.ssh/config: as before')
  assert.deepEqual(sshDest('taskdesk.mesh.internal', null), ['taskdesk.mesh.internal'], 'the app not running')
  assert.deepEqual(sshDest('taskdesk.mesh.internal', { ...live, ssh: '' }), ['taskdesk.mesh.internal'])
  assert.equal(onMesh('x@taskdesk.mesh.internal', live), true)
  assert.equal(onMesh('x@taskdesk.mesh.internal.example.com', live), false)
})

test('the gateway: the app\'s proxy on the Taskdesk network, the MagicDNS name on Tailscale', () => {
  assert.equal(gatewayUrl('td-alice@taskdesk.mesh.internal', 7391, { live, run: () => assert.fail('no ssh needed') }), 'http://127.0.0.1:31000/gateway')
  assert.equal(meshGatewayBase(live), 'http://127.0.0.1:31000/gateway')
  let args = null
  const run = (cmd, a) => ((args = a), { status: 0, stdout: JSON.stringify({ Self: { DNSName: 'myserver.tailxxxx.ts.net.' } }) })
  assert.equal(gatewayUrl('root@myserver', 7392, { live, run }), 'http://myserver.tailxxxx.ts.net:7392')
  assert.deepEqual(args, ['-o', 'ConnectTimeout=15', 'root@myserver', 'tailscale status --json'])
  assert.throws(() => gatewayUrl('root@myserver', 7391, { live: null, run: () => ({ status: 255 }) }), /Taskdesk network/)
  assert.equal(gatewayUrl('http://127.0.0.1:31000/gateway/u/alice/'), 'http://127.0.0.1:31000/gateway/u/alice')
})

test('the gateway\'s headers carry the proxy\'s secret only when the gateway is the app\'s proxy', () => {
  assert.deepEqual(gatewayHeaders('k', { url: 'http://127.0.0.1:31000/gateway/u/alice', live }), { Authorization: 'Bearer k', 'X-Taskdesk-Net': SECRET })
  assert.deepEqual(gatewayHeaders('k', { url: 'http://myserver.tailxxxx.ts.net:7391/u/alice', live }), { Authorization: 'Bearer k' })
  assert.deepEqual(gatewayHeaders('k', { url: 'http://127.0.0.1:31000/gateway/u/alice', live: null }), { Authorization: 'Bearer k' })
  assert.deepEqual(proxyHeaders('http://127.0.0.1:310001/x', live), {}, 'another port')
})

test('memory sync reaches the server through the forward, read at every call', () => {
  const calls = []
  const run = (cmd, a) => (calls.push(a), { status: 0, stdout: '{}' })
  sshRemote('td-alice@taskdesk.mesh.internal', null, { live, run })('list', '~/.taskdesk/memory')
  assert.deepEqual(calls[0].slice(0, 9), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '31022', '-o', 'HostKeyAlias=taskdesk.mesh.internal', '-o'])
  assert.equal(calls[0][10], 'td-alice@127.0.0.1')
  sshRemote('myserver', null, { live, run })('list', '~/.taskdesk/memory')
  assert.equal(calls[1][4], 'myserver')
})

test('the gateway waits for a Tailscale address only where Tailscale is', () => {
  assert.equal(hasTailscale(() => false), false)
  assert.equal(hasTailscale(f => f === '/usr/bin/tailscale'), true)
})

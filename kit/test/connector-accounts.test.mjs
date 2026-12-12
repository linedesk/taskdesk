// `taskdesk add <service> --account <a>` (lib/connectors.mjs): each account gets its own connector "<service>-<label>".
// An account name with no Latin letter or digit gets a stable hashed label instead of none, and a second account whose
// name gives the same label is refused instead of silently replacing the first one's connector (its email and key name).
// Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ckaccounts-')))
const bin = path.join(root, 'fakebin')
fs.mkdirSync(bin)
// Nothing here may reach the real Claude Code or the Keychain.
fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = path.join(root, '.config', 'taskdesk')
process.env.TASKDESK_KIT_SECRETS = 'file'
process.env.PATH = `${bin}:/usr/bin:/bin`
const { accountLabel, addConnector, loadConnectors, saveConnectors } = await import('../lib/connectors.mjs')
const { slug } = await import('../lib/util.mjs')

const add = (id, opts = {}) => addConnector(id, { noPrompt: true, quiet: true, ...opts })
const file = path.join(process.env.TASKDESK_KIT_HOME, 'connectors.json')
const reset = () => fs.rmSync(file, { force: true })
const keyNames = c => [...JSON.stringify(c.headers ?? c.env ?? {}).matchAll(/\$\{([^}]+)\}/g)].map(m => m[1])

test('an account name in another script does not replace the plain connector', async () => {
  reset()
  assert.equal(await add('linear'), 'linear')
  const before = loadConnectors().linear
  const name = await add('linear', { account: 'Работа' })
  assert.match(name, /^linear-account-[0-9a-f]{8}$/)
  const all = loadConnectors()
  assert.deepEqual(all.linear, before)
  assert.deepEqual(keyNames(all.linear), ['LINEAR_API_KEY'])
  assert.equal(all[name].accountName, 'Работа')
  for (const k of keyNames(all[name])) assert.match(k, /^[A-Z_][A-Z0-9_]*$/)
  assert.notDeepEqual(keyNames(all[name]), ['LINEAR_API_KEY'])
})

test('an account name in another script gives the same label every time, and a different one for other words', async () => {
  reset()
  const name = await add('linear', { account: 'Работа' })
  assert.match(name, /^linear-account-[0-9a-f]{8}$/)
  assert.equal(await add('linear', { account: 'Работа' }), name)
  assert.equal(Object.keys(loadConnectors()).length, 1)
  const label = accountLabel('Работа')
  assert.equal(name, `linear-${label}`)
  assert.equal(accountLabel(' работа '), label)
  assert.notEqual(accountLabel('Дом'), label)
  assert.notEqual(accountLabel('仕事'), label)
  // Latin names keep the plain slug, and no name stays no account.
  assert.equal(accountLabel('Acme Inc'), slug('Acme Inc'))
  assert.equal(accountLabel(undefined), null)
  assert.equal(accountLabel('  '), null)
})

test('a second account whose name gives the same label is refused, and the first stays', async () => {
  reset()
  assert.equal(await add('linear', { account: 'Café' }), 'linear-cafe')
  const linear = loadConnectors()['linear-cafe']
  await assert.rejects(add('linear', { account: 'Cafe' }), /linear-cafe is already there for another account \("Café"\).*--account <another name>.*taskdesk remove linear-cafe/)
  assert.deepEqual(loadConnectors()['linear-cafe'], linear)

  assert.equal(await add('google', { account: 'work', email: 'a@example.com' }), 'google-work')
  const google = loadConnectors()['google-work']
  await assert.rejects(add('google', { account: 'Work', email: 'b@example.com' }), /google-work is already there for another account \(a@example\.com\)/)
  assert.deepEqual(loadConnectors()['google-work'], google)
  assert.equal(google.env.USER_GOOGLE_EMAIL, 'a@example.com')
})

test('adding the same account again updates its connector', async () => {
  reset()
  assert.equal(await add('linear', { account: 'Acme Inc' }), 'linear-acme-inc')
  const fresh = loadConnectors()['linear-acme-inc']
  const stale = { ...loadConnectors(), 'linear-acme-inc': { ...fresh, url: 'https://old.example.com/mcp' } }
  saveConnectors(stale)
  assert.equal(await add('linear', { account: 'acme-inc' }), 'linear-acme-inc')
  const again = loadConnectors()['linear-acme-inc']
  assert.equal(again.url, fresh.url)
  assert.deepEqual(again.headers, fresh.headers)
  assert.equal(await add('google', { account: 'work', email: 'a@example.com' }), 'google-work')
  assert.equal(await add('google', { account: 'work', email: 'A@example.com' }), 'google-work')
  // Saved before the typed name was kept: matched by its email, as before.
  const { accountName: _, ...old } = loadConnectors()['google-work']
  saveConnectors({ ...loadConnectors(), 'google-work': old })
  assert.equal(await add('google', { account: 'Work', email: 'a@example.com' }), 'google-work')
  assert.equal(Object.keys(loadConnectors()).length, 2)
})

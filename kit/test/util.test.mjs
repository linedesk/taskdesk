// Unit tests for kit/lib/util.mjs. HOME and TASKDESK_KIT_HOME are isolated to a temp directory.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const prevHome = Object.hasOwn(process.env, 'HOME') ? process.env.HOME : undefined
const prevKitHome = Object.hasOwn(process.env, 'TASKDESK_KIT_HOME') ? process.env.TASKDESK_KIT_HOME : undefined

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-util-')))
const kitHome = path.join(root, 'kit')
process.env.HOME = root
process.env.TASKDESK_KIT_HOME = kitHome

after(() => {
  if (prevHome === undefined) delete process.env.HOME
  else process.env.HOME = prevHome

  if (prevKitHome === undefined) delete process.env.TASKDESK_KIT_HOME
  else process.env.TASKDESK_KIT_HOME = prevKitHome

  fs.rmSync(root, { recursive: true, force: true })
})

const { slug, fill, placeholders, readJson, writeJson } = await import('../lib/util.mjs')

test('slug normalizes mixed case and punctuation', () => {
  assert.equal(slug('Notion Work!'), 'notion-work')
})

test('fill expands HOME and supplied placeholder keys', () => {
  const seen = []
  const result = fill('${HOME}/connectors/${API_KEY}', key => {
    seen.push(key)
    return { API_KEY: 'secret-token' }[key]
  })
  assert.equal(result, `${root}/connectors/secret-token`)
  assert.deepEqual(seen, ['API_KEY'])
})

test('placeholders returns supplied keys while skipping HOME', () => {
  assert.deepEqual(placeholders('${HOME}/connectors/${API_KEY}'), ['API_KEY'])
})

test('readJson returns fallback for a missing file', () => {
  const fallback = { fallback: true }
  const missing = path.join(root, 'missing.json')
  assert.deepEqual(readJson(missing, fallback), fallback)
})

test('readJson returns fallback for malformed JSON', () => {
  const dir = path.join(root, 'bad-json')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'invalid.json')
  fs.writeFileSync(file, '{not valid json')
  const fallback = { fallback: true }
  assert.deepEqual(readJson(file, fallback), fallback)
})

test('writeJson writes valid JSON and leaves no temp file behind', () => {
  const dir = path.join(root, 'write-json', 'nested')
  const file = path.join(dir, 'config.json')
  const payload = { name: 'notion-work', enabled: true }

  writeJson(file, payload)

  assert.deepEqual(fs.readdirSync(dir), ['config.json'])
  assert.equal(fs.readFileSync(file, 'utf8'), `${JSON.stringify(payload, null, 2)}\n`)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), payload)
})


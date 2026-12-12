// Connector header handling (lib/connectors.mjs addConnector). HOME and TASKDESK_KIT_HOME are temp folders.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const prevHome = Object.hasOwn(process.env, 'HOME') ? process.env.HOME : undefined
const prevKitHome = Object.hasOwn(process.env, 'TASKDESK_KIT_HOME') ? process.env.TASKDESK_KIT_HOME : undefined

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'td-connectors-')))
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

const { addConnector } = await import('../lib/connectors.mjs')

test('addConnector keeps non-secret fixed headers out of secret placeholders', async () => {
  const cacheDir = path.join(root, '.cache', 'taskdesk')
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.writeFileSync(
    path.join(cacheDir, 'directory.json'),
    JSON.stringify({
      fetchedAt: Date.now(),
      entries: [
        {
          id: 'acme',
          kind: 'directory',
          registryName: 'com.acme/mcp',
          trust: 'official',
          title: 'Acme',
          description: 'Acme test server',
          transport: 'http',
          url: 'https://mcp.example.com/mcp',
          headers: [
            { name: 'Authorization', secret: true, required: true, description: 'API token' },
            { name: 'X-Api-Version', value: '2025-01-01', secret: false, required: false },
          ],
        },
      ],
    }),
  )

  const name = await addConnector('acme', { noPrompt: true, quiet: true })
  assert.equal(name, 'acme')

  const saved = JSON.parse(fs.readFileSync(path.join(kitHome, 'connectors.json'), 'utf8'))
  assert.deepEqual(saved.connectors.acme.headers, {
    Authorization: 'Bearer ${ACME_TOKEN}',
  })
})


// Antigravity CLI discovery (lib/agybin.mjs): pinned system binary first, ~/.gemini/bin, ~/.local/bin, Homebrew, PATH,
// fail-closed on shared servers (systemOnly), and executable-file checks on disk.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGY_SYSTEM, isExecutable, resolveAgyIn } from '../lib/agybin.mjs'

const has = (set) => (p) => set.includes(p)

test('resolveAgyIn: pinned system binary wins, then ~/.gemini/bin, ~/.local/bin, Homebrew, and absolute PATH entries', () => {
  const base = { home: '/home/alex', pathVar: '/usr/bin:/opt/custom/bin' }
  assert.equal(resolveAgyIn({ ...base, exec: has([AGY_SYSTEM, '/home/alex/.gemini/bin/agy']) }), AGY_SYSTEM)
  assert.equal(resolveAgyIn({ ...base, exec: has(['/home/alex/.gemini/bin/agy', '/home/alex/.local/bin/agy']) }), '/home/alex/.gemini/bin/agy')
  assert.equal(resolveAgyIn({ ...base, exec: has(['/home/alex/.local/bin/agy', '/opt/homebrew/bin/agy']) }), '/home/alex/.local/bin/agy')
  assert.equal(resolveAgyIn({ ...base, exec: has(['/opt/homebrew/bin/agy', '/opt/custom/bin/agy']) }), '/opt/homebrew/bin/agy')
  assert.equal(resolveAgyIn({ ...base, exec: has(['/opt/custom/bin/agy']) }), '/opt/custom/bin/agy')
  assert.equal(resolveAgyIn({ ...base, exec: has([]) }), null)
})

test('resolveAgyIn: systemOnly fails closed to AGY_SYSTEM on shared servers', () => {
  const allUser = ['/home/alex/.gemini/bin/agy', '/home/alex/.local/bin/agy', '/opt/homebrew/bin/agy', '/usr/bin/agy']
  assert.equal(resolveAgyIn({ home: '/home/alex', pathVar: '/usr/bin', systemOnly: true, exec: has(allUser) }), null)
  assert.equal(resolveAgyIn({ home: '/home/alex', pathVar: '/usr/bin', systemOnly: true, exec: has([...allUser, AGY_SYSTEM]) }), AGY_SYSTEM)
})

test('resolveAgyIn: ignores relative PATH entries and empty home', () => {
  assert.equal(resolveAgyIn({ home: '/h', pathVar: '.:bin::/usr/bin', exec: has(['bin/agy', 'agy']) }), null)
  assert.equal(resolveAgyIn({ home: '', pathVar: '', exec: has(['.gemini/bin/agy', '.local/bin/agy']) }), null)
})

test('resolveAgyIn and isExecutable: skip folders, plain files and dangling symlinks; accept executables and valid symlinks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-agybin-'))
  try {
    const sysDir = path.join(dir, 'sys', 'agy')
    fs.mkdirSync(sysDir, { recursive: true })
    fs.mkdirSync(path.join(dir, '.gemini', 'bin'), { recursive: true })
    const plain = path.join(dir, '.gemini', 'bin', 'agy')
    fs.writeFileSync(plain, '', { mode: 0o644 })
    fs.mkdirSync(path.join(dir, '.local', 'bin'), { recursive: true })
    const dangling = path.join(dir, '.local', 'bin', 'agy')
    fs.symlinkSync(path.join(dir, 'missing-target'), dangling)

    const target = path.join(dir, 'real-agy')
    fs.writeFileSync(target, '#!/bin/sh\n', { mode: 0o755 })
    const linked = path.join(dir, 'linked-agy')
    fs.symlinkSync(target, linked)

    assert.equal(isExecutable(sysDir), false)
    assert.equal(isExecutable(plain), false)
    assert.equal(isExecutable(dangling), false)
    assert.equal(isExecutable(target), true)
    assert.equal(isExecutable(linked), true)

    // Replace dangling symlink with a valid symlink to the real executable.
    fs.unlinkSync(dangling)
    fs.symlinkSync(target, dangling)
    assert.equal(resolveAgyIn({ home: dir, pathVar: '', system: sysDir }), dangling)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

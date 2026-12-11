// slug (lib/util.mjs) with accented names: connector ids from catalog titles and account labels
// ("José" → "<service>-jose") keep each word whole, the same as the server's slug (server/folderpick.ts).
// Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slug } from '../lib/util.mjs'

test('slug drops accents instead of splitting the word', () => {
  assert.equal(slug('Déjà Vu'), 'deja-vu')
  assert.equal(slug('José Müller'), 'jose-muller')
  assert.equal(slug('Café'), 'cafe')
  assert.equal(slug('Łódź'), 'odz')
})

test('slug writes ß as ss, like the server', () => {
  assert.equal(slug('Größe Über Ärger'), 'grosse-uber-arger')
  assert.equal(slug('STRASSE ẞ'), 'strasse-ss')
})

test('slug leaves plain names as they were', () => {
  assert.equal(slug('GitHub (Acme)'), 'github-acme')
  assert.equal(slug('  Google -- Drive  '), 'google-drive')
  assert.equal(slug('!!!'), '')
})

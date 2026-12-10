// slug (lib/util.mjs): connector ids, catalog search words and account labels. Run: node --test test/*.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slug } from '../lib/util.mjs'

test('slug: lower case, anything else one dash, no dash at the ends', () => {
  assert.equal(slug('Notion Work!'), 'notion-work')
  assert.equal(slug('  --My  Connector!!  '), 'my-connector')
  assert.equal(slug('v2.1 (beta)'), 'v2-1-beta')
  assert.equal(slug('!!!'), '')
})

test('slug: accents are dropped, not turned into dashes', () => {
  assert.equal(slug('Café'), 'cafe')
  assert.equal(slug('Déjà Vu'), 'deja-vu')
  assert.equal(slug('José Müller'), 'jose-muller')
  assert.equal(slug('Ångström Ćevapi Şişli'), 'angstrom-cevapi-sisli')
  // Already decomposed input (a letter followed by its combining mark) gives the same.
  assert.equal(slug('México'), 'mexico')
})

test('slug: ß becomes ss, as in the folder names (server/folderpick.ts)', () => {
  assert.equal(slug('Straße'), 'strasse')
  assert.equal(slug('GROẞE Über Ärger'), 'grosse-uber-arger')
})

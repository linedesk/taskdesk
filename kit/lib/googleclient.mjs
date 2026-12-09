// Taskdesk's own Google OAuth clients, for Taskdesk Cloud only. Google's API terms (developers.google.com/terms,
// 4(b)(1)) say a developer's credentials identify that developer's API client, must not be used by other API clients
// and "may not be embedded in open source projects". So they are not in this repository, and a self-hosted install
// uses a Google Cloud project of its own (kit/docs/connectors.md > Google). A Taskdesk Cloud server gets them from
// its operator as a file outside the repository: /etc/taskdesk/google-client.json (TASKDESK_GOOGLE_CLIENT_FILE
// overrides the path), shaped
//   { "phone": "<iOS client id>", "desktop": { "id": "<Desktop client id>", "secret": "<its secret>" } }
//   - `phone`: the iOS client of the public phone app (protected connectors, server/vault.ts).
//   - `desktop`: the Desktop client of the open Google connector (workspace-mcp, kit/recipes.json `google`).
// The person's own client always wins, and TASKDESK_GOOGLE_CLIENT=off turns the file off.
import fs from 'node:fs'

export const GOOGLE_CLIENT_FILE = '/etc/taskdesk/google-client.json'

const cache = new Map()
/** The operator's clients (Taskdesk Cloud), or null: no file (every self-hosted install), unreadable, or turned off. */
export function googleClient(env = process.env) {
  if (String(env.TASKDESK_GOOGLE_CLIENT ?? '').trim().toLowerCase() === 'off') return null
  const file = env.TASKDESK_GOOGLE_CLIENT_FILE?.trim() || GOOGLE_CLIENT_FILE
  if (!cache.has(file)) {
    let v = null
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (j && typeof j === 'object') v = j
    } catch {}
    cache.set(file, v)
  }
  return cache.get(file)
}

/** The kit's key names of the open Google connector's client (one pair: both come from the same client). */
export const GOOGLE_KEYS = ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']

/**
 * A built-in value for a key the person has not stored: the Cloud's Desktop client, only while neither key of the
 * pair is stored (an own client ID never runs with the Cloud's secret, or the other way round). `stored(name)` reads
 * the person's own store.
 */
export function builtinSecret(name, stored, env = process.env) {
  const i = GOOGLE_KEYS.indexOf(name)
  if (i < 0) return null
  if (GOOGLE_KEYS.some((k) => stored(k) != null)) return null
  const c = googleClient(env)?.desktop
  const v = i === 0 ? c?.id : c?.secret
  return typeof v === 'string' && v ? v : null
}

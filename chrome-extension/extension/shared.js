// Helpers shared by the popup, the confirm page and the service worker. No remote code, no eval.

/** A bridge address we accept: wss://<host>[:port]/chromebridge, or ws:// only on this computer (a local dev server). */
export function validServer(s) {
  const v = String(s || '').trim()
  return /^wss:\/\/[A-Za-z0-9.\-[\]:]+\/chromebridge$/.test(v) || /^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/chromebridge$/.test(v)
}

/** The host a person recognizes (no scheme, no path). */
export function hostOf(server) {
  try { return new URL(String(server).replace(/^ws/, 'http')).host } catch { return '' }
}

/** Where the confirm page trades the code for a token: https://<host>/chromebridge/pair. */
export function pairUrl(server) {
  return String(server).replace(/^ws/, 'http') + '/pair'
}

/** Reads a pasted connect code `tdc1.<base64url {s, c}>`; null when it is not one. */
export function parseCode(text) {
  const m = /^tdc1\.([A-Za-z0-9_-]+)$/.exec(String(text || '').trim())
  if (!m) return null
  try {
    const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/')
    const j = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))
    if (!validServer(j.s) || !/^[0-9a-f]{32}$/.test(String(j.c))) return null
    return { server: j.s, code: j.c }
  } catch { return null }
}

import { hostOf, pairUrl, validServer } from './shared.js'

const $ = (id) => document.getElementById(id)
// Read the code once and drop it from the address bar and history.
const params = new URLSearchParams(location.hash.slice(1))
history.replaceState(null, '', location.pathname)
const server = params.get('s') || ''
const code = params.get('c') || ''
const valid = validServer(server) && /^[0-9a-f]{32}$/.test(code)

$(valid ? 'ask' : 'bad').hidden = false
$('host').textContent = hostOf(server)

$('cancel').addEventListener('click', () => window.close())
$('close').addEventListener('click', () => window.close())
$('ok').addEventListener('click', async () => {
  $('ok').disabled = true
  $('err').hidden = true
  try {
    // text/plain keeps this a simple request (no preflight); the server answers with CORS for extension origins.
    const r = await fetch(pairUrl(server), { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ code }), credentials: 'omit' })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || typeof j.token !== 'string' || j.token.length < 32) throw new Error(j.error || `Taskdesk answered ${r.status}.`)
    await chrome.storage.local.set({ server, token: j.token, off: false })
    $('ask').hidden = true
    $('doneHost').textContent = hostOf(server)
    $('done').hidden = false
  } catch (e) {
    $('err').textContent = `Could not connect: ${e.message || e}`
    $('err').hidden = false
    $('ok').disabled = false
  }
})

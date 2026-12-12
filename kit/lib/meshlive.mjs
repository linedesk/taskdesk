// The Taskdesk network on this computer (docs/mesh.md): a server joined in the desktop app is reached only through the
// app's helper. While the app runs it writes mesh-live.json into its own folder (electron/mesh.cjs writeLive, 0600,
// gone when the app quits): { url: the proxy http://127.0.0.1:<port>, secret: the proxy's per-start secret, ssh: the
// loopback SSH forward 127.0.0.1:<port> to the server's sshd, name: the server's name on the network }.
// The kit's commands that talk to the server use it on every platform, while Tailscale setups go on as before:
//   - ssh (export-to, use-server, memory sync): a host whose name is the server's network name goes to the forward,
//     with that name as its known_hosts alias (the forward's port changes with every start of the app);
//   - the connector gateway: <proxy>/gateway/u/<person> (server/gatewayroute.ts), with the secret in the headers.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** The desktop app's own folder (Electron's userData for "Taskdesk") on this platform. */
export function appDir({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Taskdesk')
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Taskdesk')
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Taskdesk')
}

/** The live network of the running app, checked; null when the app does not run a Taskdesk network now. */
export function readLive({ file = path.join(appDir(), 'mesh-live.json') } = {}) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(j.url) || !/^[0-9a-f]{32,128}$/i.test(j.secret)) return null
    return {
      url: j.url,
      secret: j.secret,
      ssh: typeof j.ssh === 'string' && /^127\.0\.0\.1:\d{2,5}$/.test(j.ssh) ? j.ssh : '',
      name: typeof j.name === 'string' && /^[a-z0-9.-]+$/i.test(j.name) ? j.name.toLowerCase() : '',
    }
  } catch {
    return null
  }
}

/** `[user@]name` → { user, name }. */
const split = host => {
  const at = String(host).lastIndexOf('@')
  return at < 0 ? { user: '', name: String(host) } : { user: String(host).slice(0, at), name: String(host).slice(at + 1) }
}

/** Whether `host` ([user@]name) names the server of the live network. */
export const onMesh = (host, live) => !!live?.name && split(host).name.toLowerCase() === live.name

/**
 * The ssh arguments that reach `host` ([user@]name) before the command: through the app's SSH forward when the host is
 * the server of the live network, else the host as it is (Tailscale, a name in ~/.ssh/config). Pure.
 */
export function sshDest(host, live) {
  if (!onMesh(host, live) || !live.ssh) return [host]
  const { user, name } = split(host)
  const port = live.ssh.split(':')[1]
  return ['-p', port, '-o', `HostKeyAlias=${name.toLowerCase()}`, '-o', 'StrictHostKeyChecking=accept-new', `${user ? `${user}@` : ''}127.0.0.1`]
}

/** The headers the app's proxy wants for `url` (the secret), when `url` goes to it; else none. */
export function proxyHeaders(url, live) {
  if (!live || typeof url !== 'string') return {}
  return url === live.url || url.startsWith(`${live.url}/`) ? { 'X-Taskdesk-Net': live.secret } : {}
}

/** The person's gateway through the app's proxy (server/gatewayroute.ts): <proxy>/gateway. */
export const meshGatewayBase = live => `${live.url}/gateway`

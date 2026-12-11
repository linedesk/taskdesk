// Where the Google Antigravity CLI (`agy`) lives on this machine, shared by the service (server/antigravity.ts) and the
// kit's token renewal (kit/lib/plans.mjs). Priority: the pinned root-owned system binary first (scripts/install-agy.sh),
// then Antigravity's own default install (~/.gemini/bin/agy), ~/.local/bin/agy, Homebrew, and absolute PATH entries.
// On a shared server (systemOnly) only AGY_SYSTEM counts, matching deploy/taskdesk-as's `agy` mode.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Where install-agy.sh puts the pinned CLI: root-owned, so agy's own updater cannot replace it. */
export const AGY_SYSTEM = '/usr/local/bin/agy'

/** An executable file (not a folder, not a dangling symlink). */
export function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK)
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/** Pure: the first executable `agy`, or null. `exec` decides what counts (injected in tests). */
export function resolveAgyIn({ home = '', pathVar = '', system = AGY_SYSTEM, systemOnly = false, exec = isExecutable }) {
  if (systemOnly) return exec(system) ? system : null
  const fixed = [system, home ? path.join(home, '.gemini/bin/agy') : '', home ? path.join(home, '.local/bin/agy') : '', '/opt/homebrew/bin/agy'].filter(Boolean)
  const hit = fixed.find(exec)
  if (hit) return hit
  for (const dir of pathVar.split(':')) {
    if (!dir || !dir.startsWith('/')) continue // a relative PATH entry depends on the folder a command runs in
    const p = path.join(dir, 'agy')
    if (exec(p)) return p
  }
  return null
}

/** The agy binary on this machine, or null when it is not installed. */
export function agyBin({ systemOnly = false, home = os.homedir(), pathVar = process.env.PATH ?? '' } = {}) {
  return resolveAgyIn({ home, pathVar, systemOnly })
}

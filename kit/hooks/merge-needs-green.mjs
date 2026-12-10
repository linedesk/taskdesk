#!/usr/bin/env node
// taskdesk merge-needs-green: a PreToolUse hook that stops a PR merge while its checks fail or still run.
// Branch protection needs a paid GitHub plan for private repos; this guards every agent's merge for free.
// Checked: `gh pr merge [<number|url|branch>] [-R owner/repo]` as a command, and the GitHub MCP tools
// `mcp__github*__merge_pull_request` (owner, repo, pullNumber). It asks `gh pr checks --json name,bucket`, only the
// required checks when the branch has any (`--required`; in taskdeskdev/taskdesk the CI core, while iOS, Android,
// the design audit and the desktop builds run after the merge), else all of them:
// a check in "fail" or "cancel" blocks, one in "pending" blocks (wait with `gh pr checks <n> --watch --required`).
// No checks, or gh cannot answer: the merge may run (the hook never blocks on its own error).
// A Mac build stands in for a slow macOS CI check that still runs: after the agent built and tested the PR's head commit
// on the person's Mac, it sets a commit status `mac-build/<check name>` = success on that commit (`MAC_BUILD` below).
// A check in "pending" with such a passing status no longer blocks; a failed check always blocks, and a new push needs
// a new Mac build (the status belongs to one commit).
// Bot levels: a Taskdesk Bot's session has TASKDESK_BOT_LEVEL (0 watch, 1 propose, 2 merge on green, 3 deploy). Below 2
// every PR merge is refused, below 3 every deploy or publish command (DEPLOY below). The Bot then asks on a card.
// Merge queue: in a repository with a `queue` label (`gh label list`; any gh error counts as none) a direct merge is
// refused: the agent labels the PR `queue` and waits for the queue (taskdeskdev/taskdesk: scripts/merge-queue).
// Cancelled runs: `gh run cancel`, the REST cancel and force-cancel calls (`gh api`/`curl` …/actions/runs/<id>/cancel)
// and the GitHub MCP `cancel_workflow_run` are refused everywhere: builds and deploys run to the end. Only in an
// emergency: a command that starts with `TASKDESK_EMERGENCY=1` and names its reason in a `# comment` (CANCEL below).
// Turned on by a profile that lists "merge-needs-green" under "hooks" (profiles/team).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const AT = String.raw`(?:^|[;&|(\n]|\b(?:then|do|else)\s)\s*(?:(?:sudo|command|exec|nohup|env|timeout\s+\S+|\w+=\S*)\s+)*`
const MERGE = new RegExp(AT + String.raw`gh\s+pr\s+merge\b([^;&|\n]*)`)

/** The PR a tool call merges: { target, repo } (target '' = the current branch's PR), or null. */
export function mergeTarget(call) {
  const name = String(call?.tool_name ?? '')
  const input = call?.tool_input ?? {}
  if (/^mcp__github[^_]*__merge_pull_request$/.test(name)) {
    if (!input.owner || !input.repo || !input.pullNumber) return null
    return { target: String(input.pullNumber), repo: `${input.owner}/${input.repo}` }
  }
  if (name !== 'Bash') return null
  const m = MERGE.exec(String(input.command ?? ''))
  if (!m) return null
  const words = (m[1].match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
  let target = ''
  let repo = null
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (w === '-R' || w === '--repo') { repo = words[++i] ?? null; continue }
    if (w.startsWith('--repo=')) { repo = w.slice(7); continue }
    if (/^-(t|b|F|A|-subject|-body|-body-file|-author-email|-match-head-commit)$/.test(w)) { i++; continue }
    if (w.startsWith('-')) continue
    if (!target) target = w.replace(/^['"]|['"]$/g, '')
  }
  return { target, repo }
}

/** Commands that cancel a workflow run. */
export const CANCEL = new RegExp(AT + String.raw`(?:gh\s+run\s+cancel\b|(?:gh\s+api|curl)\b[^;&|\n]*actions/runs/[^\s/]+/(?:force-)?cancel\b)`)

/** Why this call may not cancel a run, or null: only `TASKDESK_EMERGENCY=1 <command>  # <reason>` may. */
export function cancelBlock(call) {
  const name = String(call?.tool_name ?? '')
  const how = 'Builds and deploys always run to the end. Only in an emergency (label the fix `queue:hotfix`): start the command with `TASKDESK_EMERGENCY=1` and name the reason in a comment, e.g. `TASKDESK_EMERGENCY=1 gh run cancel <id>  # <why>`.'
  if (/^mcp__github[^_]*__cancel_workflow_run$/.test(name)) return `no cancelling of workflow runs. ${how}`
  if (name !== 'Bash') return null
  const cmd = String(call?.tool_input?.command ?? '')
  if (!CANCEL.test(cmd)) return null
  if (/^\s*TASKDESK_EMERGENCY=1\s/.test(cmd) && /#\s*\S/.test(cmd)) return null
  return `no cancelling of workflow runs. ${how}`
}

/** The repository a merge target names: its -R, else the owner/repo of a PR URL, else null (the cwd's). */
export function repoOf(t) {
  if (t.repo) return t.repo
  const m = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/.exec(t.target || '')
  return m ? m[1] : null
}

/** The refusal of a direct merge in a repository with a merge queue (labels: the repo's label names). */
export function queueBlock(t, labels) {
  if (!Array.isArray(labels) || !labels.includes('queue')) return null
  const n = /(\d+)\/?$/.exec(t.target || '')?.[1] || '<n>'
  return `this repository merges through its merge queue: never merge by hand. Label the PR instead: \`gh pr edit ${n} --add-label queue\` (an urgent fix: \`queue:hotfix\`), then wait with \`node scripts/merge-queue/merge-queue.mjs wait ${n}\` (or the queue command the repo's CLAUDE.md names).`
}

/** Commands that ship to production or publish: deploy scripts and the usual deploy CLIs. */
export const DEPLOY = new RegExp(String.raw`(?:^|[\s;&|("'/])(?:update-server\.sh|public-publish\.sh|wrangler\s+(?:pages\s+)?deploy|vercel\b[^;&|\n]*--prod|fly\s+deploy|kamal\s+deploy|(?:pnpm|npm|yarn)\s+(?:run\s+)?deploy\b|gh\s+workflow\s+run\s+\S*deploy|git\s+push\s+(?:\S+\s+)*(?:heroku|production)\b)`)

/** Why a Bot at this level may not run this call, or null. level: TASKDESK_BOT_LEVEL ('' = not a Bot). */
export function levelBlock(call, level) {
  if (level === undefined || level === null || level === '') return null
  const l = Number(level)
  if (!Number.isFinite(l)) return null
  if (l < 2 && mergeTarget(call)) return `this Bot is at level ${l}: merging needs level 2. Put the ready merge on a card (or ask the person to raise the level in Bot settings).`
  if (l < 3 && call?.tool_name === 'Bash' && DEPLOY.test(String(call?.tool_input?.command ?? ''))) return `this Bot is at level ${l}: deploying or publishing needs level 3. Put it on a card (or ask the person to raise the level in Bot settings).`
  return null
}

/** The commit status context a Mac build sets for the CI check it stands in for. */
export const MAC_BUILD = 'mac-build/'

/** Why the merge must wait, or null: checks = [{ name, bucket }]. */
export function verdict(checks) {
  const bad = checks.filter((c) => c.bucket === 'fail' || c.bucket === 'cancel')
  if (bad.length) return `checks failed: ${bad.map((c) => c.name).join(', ')}. Fix them first; never merge red.`
  const onMac = new Set(checks.filter((c) => c.bucket === 'pass' && c.name.startsWith(MAC_BUILD)).map((c) => c.name.slice(MAC_BUILD.length)))
  const wait = checks.filter((c) => c.bucket === 'pending' && !onMac.has(c.name))
  if (wait.length) return `checks still run: ${wait.map((c) => c.name).join(', ')}. Wait with \`gh pr checks <n> --watch\`, then merge.`
  return null
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  let call = {}
  try { call = JSON.parse(fs.readFileSync(0, 'utf8') || '{}') } catch { process.exit(0) }
  const lv = levelBlock(call, process.env.TASKDESK_BOT_LEVEL)
  if (lv) {
    process.stderr.write(`Blocked by taskdesk (merge-needs-green): ${lv}\n`)
    process.exit(2)
  }
  const cancel = cancelBlock(call)
  if (cancel) {
    process.stderr.write(`Blocked by taskdesk (merge-needs-green): ${cancel}\n`)
    process.exit(2)
  }
  const t = mergeTarget(call)
  if (!t) process.exit(0)
  const repo = repoOf(t)
  const lr = spawnSync('gh', ['label', 'list', ...(repo ? ['--repo', repo] : []), '--search', 'queue', '--json', 'name', '--limit', '50'], { cwd: call.cwd || process.cwd(), encoding: 'utf8', timeout: 10_000 })
  let labels = []
  try { labels = (JSON.parse(lr.stdout || '[]') || []).map((l) => l.name) } catch {}
  const queued = queueBlock(t, labels)
  if (queued) {
    process.stderr.write(`Blocked by taskdesk (merge-needs-green): ${queued}\n`)
    process.exit(2)
  }
  const args = ['pr', 'checks', ...(t.target ? [t.target] : []), ...(t.repo ? ['--repo', t.repo] : []), '--json', 'name,bucket']
  const ask = (extra) => {
    const r = spawnSync('gh', [...args, ...extra], { cwd: call.cwd || process.cwd(), encoding: 'utf8', timeout: 25_000 })
    try { const v = JSON.parse(r.stdout || '[]'); return Array.isArray(v) ? v : [] } catch { return null }
  }
  // The required checks when the branch has any (only the core blocks; the slow ones run after the merge),
  // else every check.
  const required = ask(['--required'])
  let checks = required && required.length ? required : ask([])
  if (!checks) process.exit(0)
  const why = Array.isArray(checks) ? verdict(checks) : null
  if (why) {
    process.stderr.write(`Blocked by taskdesk (merge-needs-green): PR ${t.target || '(current branch)'}: ${why}\n`)
    process.exit(2)
  }
  process.exit(0)
}

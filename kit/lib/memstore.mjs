// Taskdesk memory: one memory per person that every engine shares (Claude Code, Codex, Antigravity, local models).
// docs/memory.md is the spec. The store is a plain folder in the person's home, by default ~/.taskdesk/memory:
//   - one fact per file (<name>.md) with frontmatter: name, description, metadata.type (user | feedback | project |
//     reference), metadata.updated, metadata.source, optional metadata.project (a folder the note is only for);
//   - MEMORY.md, the index: one line per note, `- [Title](name.md) — hook`.
// That is exactly the format of Claude Code's own auto memory, so Claude Code uses the store natively (Taskdesk points
// its autoMemoryDirectory here) and the other engines use it through the taskdesk `memory_*` tools (server/memory.ts).
// A note that goes is moved to .trash/ (undo) and gets a tombstone in .tombstones.json, so memsync deletes it on the
// other side too and an import does not bring it back.
// Only node: built-ins; the server runs it as the person through `taskdesk memory … --json` (kit/bin/taskdesk).
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const INDEX = 'MEMORY.md'
export const TYPES = ['user', 'feedback', 'project', 'reference']
/** The store as Claude Code's settings name it (autoMemoryDirectory). */
export const STORE_SETTING = '~/.taskdesk/memory'
/** Limits a save checks (the curator keeps the store under them). */
export const LIMITS = { notes: 300, description: 200, body: 4000, index: 4000 }
/** Folders Claude Code keeps memory in by itself, besides autoMemoryDirectory (imported, never written). */
const LEGACY = '~/.claude/memory'

const NOTE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex')
const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10)

export const expand = (d, home = os.homedir()) => d.replace(/^~(?=\/|$)/, home)
/** The store of a person: TASKDESK_MEMORY_DIR, else ~/.taskdesk/memory. */
export const storeDir = (home = os.homedir(), env = process.env) => expand(env.TASKDESK_MEMORY_DIR || STORE_SETTING, home)

/** A note's name from free text: lower-case kebab, at most 60 characters. */
export const slugOf = (s) =>
  String(s ?? '')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '')

// ---------- one note ----------

/** Frontmatter + body → { meta, body }. Reads Claude Code's notes too (type at the top or under metadata). */
export function parseNote(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!m) return { meta: {}, body: text.trim() }
  const meta = {}
  let block = null
  for (const line of m[1].split(/\r?\n/)) {
    const top = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    const sub = /^\s+([A-Za-z_][\w-]*):\s*(.*)$/.exec(line)
    if (top) {
      const v = unquote(top[2])
      if (v === '') {
        block = top[1]
        meta[block] = meta[block] ?? {}
      } else {
        block = null
        meta[top[1]] = v
      }
    } else if (sub && block) meta[block][sub[1]] = unquote(sub[2])
  }
  const md = typeof meta.metadata === 'object' ? meta.metadata : {}
  return {
    meta: {
      name: meta.name ?? null,
      description: meta.description ?? '',
      type: md.type ?? meta.type ?? null,
      updated: md.updated ?? meta.updated ?? null,
      source: md.source ?? meta.source ?? null,
      project: md.project ?? meta.project ?? null,
    },
    body: m[2].trim(),
  }
}

const unquote = (v) => {
  v = v.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1).replace(/\\"/g, '"')
  return v
}
const yamlValue = (v) => (/^[\w./@~ -]*$/.test(v) && !/^\s|\s$/.test(v) && v !== '' ? v : JSON.stringify(v))

/** { name, description, type, updated, source, project }, body → the file's text. */
export function renderNote(meta, body) {
  const lines = ['---', `name: ${yamlValue(meta.name)}`, `description: ${yamlValue(oneLine(meta.description))}`, 'metadata:']
  lines.push(`  type: ${meta.type ?? 'reference'}`)
  if (meta.updated) lines.push(`  updated: ${meta.updated}`)
  if (meta.source) lines.push(`  source: ${yamlValue(String(meta.source))}`)
  if (meta.project) lines.push(`  project: ${yamlValue(String(meta.project))}`)
  lines.push('---', '', body.trim(), '')
  return lines.join('\n')
}
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

// ---------- secrets ----------

/** Text that looks like a secret (keys, tokens, private keys, a password written out). null: none found. */
export function secretIn(text) {
  const checks = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\b(?:sk|rk|pk)-(?:live|test|proj|ant|or)?-?[A-Za-z0-9_-]{20,}/, 'an API key'],
    [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
    [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
    [/\bAIza[0-9A-Za-z_-]{30,}/, 'a Google API key'],
    [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a token (JWT)'],
    [/\b(?:password|passwort|passwd|pwd|secret|api[_ -]?key|token)\s*[:=]\s*\S{6,}/i, 'a password or key written out'],
  ]
  for (const [re, what] of checks) if (re.test(text)) return what
  return null
}

// ---------- similarity ----------

const STOP = new Set('the a an and or of to in on for with is are be it this that as at by from not no use when what how into only'.split(' '))
const words = (s) => new Set(String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)))
/** Word overlap of two texts, 0..1 (Jaccard). */
export function similarity(a, b) {
  const A = words(a)
  const B = words(b)
  if (!A.size || !B.size) return 0
  let both = 0
  for (const w of A) if (B.has(w)) both++
  return both / (A.size + B.size - both)
}
/** Two notes that say the same: similar description, or a similar whole text. */
const sameFact = (a, b) => Math.max(similarity(a.description, b.description), similarity(`${a.description} ${a.body}`, `${b.description} ${b.body}`))
export const DUPLICATE = 0.55
/** Lint shows pairs from this score on: candidates the curator reads and judges (a save refuses only from DUPLICATE). */
export const LIKELY_DUPLICATE = 0.45

// ---------- the store ----------

const readJson = (p, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}
function writeAtomic(p, text, mtimeMs = null) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  const tmp = path.join(path.dirname(p), `.${path.basename(p)}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  if (mtimeMs) fs.utimesSync(tmp, new Date(mtimeMs), new Date(mtimeMs))
  fs.renameSync(tmp, p)
}

export class Store {
  constructor(dir) {
    this.dir = dir
  }

  file(name) {
    const f = name.endsWith('.md') ? name : `${name}.md`
    if (!NOTE_FILE.test(f) || f === INDEX) throw new Error(`Not a note name: ${name}`)
    return path.join(this.dir, f)
  }

  /** Every note: { name, file, description, type, updated, source, project, body, mtimeMs, bytes }. */
  notes() {
    if (!fs.existsSync(this.dir)) return []
    const out = []
    for (const f of fs.readdirSync(this.dir).sort()) {
      if (!NOTE_FILE.test(f) || f === INDEX) continue
      const p = path.join(this.dir, f)
      let st
      try {
        st = fs.lstatSync(p)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      const text = fs.readFileSync(p, 'utf8')
      const { meta, body } = parseNote(text)
      out.push({ ...meta, name: f.slice(0, -3), file: f, body, mtimeMs: Math.floor(st.mtimeMs), bytes: Buffer.byteLength(text) })
    }
    return out
  }

  get(name) {
    const p = this.file(name)
    if (!fs.existsSync(p)) return null
    const text = fs.readFileSync(p, 'utf8')
    const { meta, body } = parseNote(text)
    const f = path.basename(p)
    return { ...meta, name: f.slice(0, -3), file: f, body, text, mtimeMs: Math.floor(fs.statSync(p).mtimeMs), bytes: Buffer.byteLength(text) }
  }

  indexText() {
    try {
      return fs.readFileSync(path.join(this.dir, INDEX), 'utf8')
    } catch {
      return ''
    }
  }

  tombstones() {
    return readJson(path.join(this.dir, '.tombstones.json'), {})
  }

  /** The index lines by file (the first line that links it). */
  indexLines() {
    const by = new Map()
    for (const l of this.indexText().split('\n')) {
      const f = /\]\(([^)\s]+\.md)\)/.exec(l)?.[1]
      if (f && !by.has(f)) by.set(f, l)
    }
    return by
  }

  /**
   * MEMORY.md again from the notes: the lines it has, in its order (a title the person or an agent wrote stays), a line
   * for every note it lacks, none for a note that is gone. Text lines that link nothing stay.
   */
  reindex() {
    const notes = new Map(this.notes().map((n) => [n.file, n]))
    const out = []
    const seen = new Set()
    for (const l of this.indexText().split('\n')) {
      const f = /\]\(([^)\s]+\.md)\)/.exec(l)?.[1]
      if (f) {
        if (!notes.has(f) || seen.has(f)) continue
        seen.add(f)
        out.push(l)
      } else if (l.trim()) out.push(l)
    }
    for (const [f, n] of notes) if (!seen.has(f)) out.push(indexLine(n))
    const text = out.length ? `${out.join('\n')}\n` : ''
    if (text !== this.indexText()) writeAtomic(path.join(this.dir, INDEX), text)
    return text
  }

  /**
   * Save one note. Same name: an update. Another note that says nearly the same: refused with its name (update that one,
   * or pass `new: true`). Checks type, sizes, secrets, the Why line of feedback and project notes, and the note count.
   * Returns { name, created, updated }.
   */
  save(input, { now = Date.now() } = {}) {
    const description = oneLine(input.description)
    const body = String(input.body ?? '').trim()
    const type = input.type
    if (!TYPES.includes(type)) throw new Error(`type must be one of ${TYPES.join(', ')}`)
    if (!description) throw new Error('description is required: one line that says when this note matters')
    if (description.length > LIMITS.description) throw new Error(`description is longer than ${LIMITS.description} characters`)
    if (!body) throw new Error('body is required: the fact itself')
    let text = body
    if ((type === 'feedback' || type === 'project') && !/\*\*why:\*\*|^why:/im.test(body)) {
      if (!input.why) throw new Error(`a ${type} note needs a why: the reason, so later agents can judge edge cases`)
      text = `${body}\n\n**Why:** ${oneLine(input.why)}${input.how ? `\n**How to apply:** ${oneLine(input.how)}` : ''}`
    }
    if (Buffer.byteLength(text) > LIMITS.body) throw new Error(`the note is longer than ${LIMITS.body} bytes: keep one fact per note`)
    const secret = secretIn(`${description}\n${text}`)
    if (secret) throw new Error(`the note seems to hold ${secret}. Secrets never go into memory: keep them in the password manager or the key store and note only where they are`)
    const name = slugOf(input.name || description)
    if (!name) throw new Error('name is required')
    const existing = this.get(name)
    const all = this.notes()
    if (!existing) {
      if (!input.new) {
        const twin = all.map((n) => ({ n, s: sameFact(n, { description, body: text }) })).filter((x) => x.s >= DUPLICATE).sort((a, b) => b.s - a.s)[0]
        if (twin) throw new Error(`a note says nearly the same: "${twin.n.name}" (${twin.n.description}). Update that one (save with name "${twin.n.name}"), or pass new: true when it is really another fact`)
      }
      if (all.length >= LIMITS.notes) throw new Error(`the memory has ${all.length} notes, the most it keeps: merge or forget old ones first`)
    }
    const meta = {
      name,
      description,
      type,
      updated: today(now),
      source: input.source ?? existing?.source ?? null,
      project: input.project === undefined ? (existing?.project ?? null) : input.project || null,
    }
    writeAtomic(this.file(name), renderNote(meta, text))
    // The index: the note's line (a title given now wins, else the line it had).
    const lines = this.indexLines()
    const f = `${name}.md`
    if (input.title || !lines.has(f)) {
      const line = indexLine({ ...meta, file: f, title: input.title })
      const idx = this.indexText()
      const next = lines.has(f) ? idx.replace(lines.get(f), line) : `${idx.replace(/\n*$/, idx ? '\n' : '')}${line}\n`
      writeAtomic(path.join(this.dir, INDEX), next)
    }
    const stones = this.tombstones()
    if (stones[f]) {
      delete stones[f]
      writeAtomic(path.join(this.dir, '.tombstones.json'), JSON.stringify(stones, null, 2))
    }
    return { name, created: !existing, updated: !!existing }
  }

  /** Move a note to .trash (undo with restore), drop its index line, leave a tombstone. */
  forget(name, { now = Date.now() } = {}) {
    const p = this.file(name)
    if (!fs.existsSync(p)) throw new Error(`No note named ${name}`)
    const f = path.basename(p)
    const trash = path.join(this.dir, '.trash')
    fs.mkdirSync(trash, { recursive: true })
    fs.renameSync(p, path.join(trash, `${now}-${f}`))
    const stones = this.tombstones()
    stones[f] = now
    writeAtomic(path.join(this.dir, '.tombstones.json'), JSON.stringify(stones, null, 2))
    this.reindex()
    pruneTrash(trash, now)
    return { name: f.slice(0, -3), forgotten: true }
  }

  /** The newest copy of a note from .trash back. */
  restore(name) {
    const f = name.endsWith('.md') ? name : `${name}.md`
    const trash = path.join(this.dir, '.trash')
    const hit = (fs.existsSync(trash) ? fs.readdirSync(trash) : []).filter((x) => x.replace(/^\d+-/, '') === f).sort().pop()
    if (!hit) throw new Error(`${name} is not in the trash`)
    if (fs.existsSync(this.file(f))) throw new Error(`A note named ${name} exists again`)
    fs.renameSync(path.join(trash, hit), this.file(f))
    const stones = this.tombstones()
    delete stones[f]
    writeAtomic(path.join(this.dir, '.tombstones.json'), JSON.stringify(stones, null, 2))
    this.reindex()
    return { name: f.slice(0, -3), restored: true }
  }

  /** The notes in the trash, newest first: { name, at }. */
  trash() {
    const dir = path.join(this.dir, '.trash')
    if (!fs.existsSync(dir)) return []
    return fs
      .readdirSync(dir)
      .map((x) => /^(\d+)-(.+)\.md$/.exec(x))
      .filter(Boolean)
      .map((m) => ({ name: m[2], at: Number(m[1]) }))
      .sort((a, b) => b.at - a.at)
  }

  /** Notes that match the words of `query` (all words count, more is better), best first. */
  search(query, { limit = 10, project = null } = {}) {
    const q = [...words(query)]
    if (!q.length) return []
    const hits = []
    for (const n of this.notes()) {
      if (!fits(n, project)) continue
      const head = words(`${n.name} ${n.description}`)
      const all = words(`${n.name} ${n.description} ${n.body}`)
      let score = 0
      for (const w of q) score += head.has(w) ? 3 : all.has(w) ? 1 : [...all].some((x) => x.startsWith(w) || w.startsWith(x)) ? 0.5 : 0
      if (score > 0) hits.push({ name: n.name, description: n.description, type: n.type, updated: n.updated, project: n.project, score, excerpt: excerpt(n.body, q) })
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.min(50, limit)))
  }

  /**
   * The index an agent gets at the start (engines without Claude Code's own memory): the notes for this folder and the
   * person, as index lines, cut at `budget` characters: notes of this folder first, then feedback and user notes, then
   * the newest. The cut says how many more there are.
   */
  brief({ project = null, budget = LIMITS.index } = {}) {
    const notes = this.notes().filter((n) => fits(n, project))
    const lines = this.indexLines()
    const rank = (n) => (n.project && project ? 0 : n.type === 'feedback' ? 1 : n.type === 'user' ? 2 : 3)
    const sorted = [...notes].sort((a, b) => rank(a) - rank(b) || String(b.updated ?? '').localeCompare(String(a.updated ?? '')) || b.mtimeMs - a.mtimeMs)
    const out = []
    let size = 0
    let more = 0
    for (const n of sorted) {
      const l = lines.get(n.file) ?? indexLine(n)
      if (size + l.length + 1 > budget) {
        more++
        continue
      }
      out.push(l)
      size += l.length + 1
    }
    return { text: out.join('\n'), shown: out.length, more, total: notes.length }
  }

  /** What the curator looks at: duplicates, notes over the limits, missing types or index lines, paths that are gone. */
  lint({ home = os.homedir() } = {}) {
    const notes = this.notes()
    const lines = this.indexLines()
    const duplicates = []
    for (let i = 0; i < notes.length; i++)
      for (let j = i + 1; j < notes.length; j++) {
        const s = sameFact(notes[i], notes[j])
        if (s >= LIKELY_DUPLICATE) duplicates.push({ a: notes[i].name, b: notes[j].name, score: Math.round(s * 100) / 100 })
      }
    const gonePaths = []
    for (const n of notes) {
      for (const m of n.body.matchAll(/`((?:~|\/(?:home|Users|opt|srv|etc|var))\/[^`\s*?]+)`/g)) {
        const p = expand(m[1], home)
        if (!fs.existsSync(p)) gonePaths.push({ name: n.name, path: m[1] })
      }
    }
    const indexBytes = Buffer.byteLength(this.indexText())
    return {
      notes: notes.length,
      bytes: notes.reduce((s, n) => s + n.bytes, 0),
      indexBytes,
      indexOver: indexBytes > LIMITS.index,
      duplicates,
      noType: notes.filter((n) => !TYPES.includes(n.type)).map((n) => n.name),
      noDescription: notes.filter((n) => !n.description).map((n) => n.name),
      tooLong: notes.filter((n) => Buffer.byteLength(n.body) > LIMITS.body).map((n) => n.name),
      notInIndex: notes.filter((n) => !lines.has(n.file)).map((n) => n.name),
      indexWithoutNote: [...lines.keys()].filter((f) => !notes.some((n) => n.file === f)),
      oldest: [...notes].sort((a, b) => a.mtimeMs - b.mtimeMs).slice(0, 10).map((n) => ({ name: n.name, updated: n.updated ?? today(n.mtimeMs) })),
      gonePaths,
    }
  }
}

/** A note fits a folder when it has no project, or the folder is that project or inside it. */
const fits = (n, project) => !n.project || (!!project && (project === n.project || project.startsWith(`${n.project.replace(/\/$/, '')}/`)))

const excerpt = (body, q) => {
  const flat = body.replace(/\s+/g, ' ')
  const i = q.map((w) => flat.toLowerCase().indexOf(w)).filter((x) => x >= 0).sort((a, b) => a - b)[0] ?? 0
  const from = Math.max(0, i - 60)
  return `${from ? '…' : ''}${flat.slice(from, from + 220)}${from + 220 < flat.length ? '…' : ''}`
}

export const indexLine = (n) => {
  const title = oneLine(n.title || titleOf(n.name))
  return `- [${title}](${n.file ?? `${n.name}.md`}) — ${oneLine(n.description).slice(0, 150)}`
}
const titleOf = (name) => {
  const t = String(name).replace(/[-_]+/g, ' ').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Keeps the last 200 notes in the trash (and none older than 180 days). */
function pruneTrash(dir, now = Date.now()) {
  const items = fs.readdirSync(dir).filter((x) => /^\d+-/.test(x)).sort()
  const old = now - 180 * 24 * 3600_000
  items.forEach((x, i) => {
    if (i < items.length - 200 || Number(x.split('-')[0]) < old) fs.rmSync(path.join(dir, x), { force: true })
  })
}

// ---------- Claude Code: import and adopt ----------

/** Claude Code's own memory folders of this home: autoMemoryDirectory, ~/.claude/memory, every project's memory. */
export function claudeFolders(home = os.homedir(), store = storeDir(home)) {
  const out = []
  const add = (d) => {
    const p = path.resolve(expand(d, home))
    if (p !== path.resolve(store) && fs.existsSync(p) && !out.includes(p)) out.push(p)
  }
  const settings = readJson(path.join(home, '.claude', 'settings.json'), {})
  if (typeof settings.autoMemoryDirectory === 'string') add(settings.autoMemoryDirectory)
  add(LEGACY)
  const projects = path.join(home, '.claude', 'projects')
  if (fs.existsSync(projects)) for (const p of fs.readdirSync(projects).sort()) add(path.join(projects, p, 'memory'))
  return out
}

/**
 * Brings Claude Code's memory into the store: every note there that is new or changed since the last import. A note the
 * store has with the same name: the newer one wins (the older goes to .trash). A note the store forgot after it last
 * changed stays forgotten. The index line Claude Code wrote comes along. State: .imported.json (path → sha1).
 * Returns { imported, updated, skipped, from }.
 */
export function importClaude({ home = os.homedir(), store = new Store(storeDir(home)), folders = claudeFolders(home, store.dir), now = Date.now() } = {}) {
  fs.mkdirSync(store.dir, { recursive: true, mode: 0o700 })
  const stateFile = path.join(store.dir, '.imported.json')
  const state = readJson(stateFile, {})
  const stones = store.tombstones()
  const res = { imported: [], updated: [], skipped: 0, from: folders }
  const lines = store.indexLines()
  let index = store.indexText()
  for (const dir of folders) {
    const theirLines = new Map()
    try {
      for (const l of fs.readFileSync(path.join(dir, INDEX), 'utf8').split('\n')) {
        const f = /\]\(([^)\s]+\.md)\)/.exec(l)?.[1]
        if (f && !theirLines.has(f)) theirLines.set(f, l)
      }
    } catch {}
    for (const f of fs.readdirSync(dir).sort()) {
      if (!NOTE_FILE.test(f) || f === INDEX) continue
      const src = path.join(dir, f)
      let st
      try {
        st = fs.lstatSync(src)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      const text = fs.readFileSync(src, 'utf8')
      const sha = sha1(text)
      if (state[src] === sha) {
        res.skipped++
        continue
      }
      state[src] = sha
      const mtime = Math.floor(st.mtimeMs)
      if (stones[f] && stones[f] >= mtime) {
        res.skipped++
        continue
      }
      const dest = path.join(store.dir, f)
      const have = fs.existsSync(dest) ? { text: fs.readFileSync(dest, 'utf8'), mtime: Math.floor(fs.statSync(dest).mtimeMs) } : null
      if (have && (sha1(have.text) === sha || have.mtime >= mtime)) {
        res.skipped++
        continue
      }
      if (have) {
        const trash = path.join(store.dir, '.trash')
        fs.mkdirSync(trash, { recursive: true })
        fs.copyFileSync(dest, path.join(trash, `${now}-${f}`))
      }
      // Claude Code's notes lack the source; a note from a project's folder says which project it came from.
      const { meta, body } = parseNote(text)
      const fromProject = dir.includes(`${path.sep}.claude${path.sep}projects${path.sep}`) ? path.basename(path.dirname(dir)) : null
      const out = renderNote({ name: meta.name ?? f.slice(0, -3), description: meta.description || firstLine(body), type: TYPES.includes(meta.type) ? meta.type : 'reference', updated: meta.updated ?? today(mtime), source: meta.source ?? `claude-code${fromProject ? `:${fromProject}` : ''}`, project: meta.project }, body)
      writeAtomic(dest, out, mtime)
      if (stones[f]) delete stones[f]
      ;(have ? res.updated : res.imported).push(f.slice(0, -3))
      if (!lines.has(f)) {
        const line = theirLines.get(f) ?? indexLine({ name: f.slice(0, -3), file: f, description: meta.description || firstLine(body) })
        index = `${index.replace(/\n*$/, index ? '\n' : '')}${line}\n`
        lines.set(f, line)
      }
    }
  }
  if (index !== store.indexText()) writeAtomic(path.join(store.dir, INDEX), index)
  writeAtomic(stateFile, JSON.stringify(state, null, 2))
  writeAtomic(path.join(store.dir, '.tombstones.json'), JSON.stringify(stones, null, 2))
  store.reindex()
  return res
}
const firstLine = (body) => oneLine(body.split('\n').find((l) => l.trim()) ?? '').replace(/^[#>*-]+\s*/, '').slice(0, 150)

/**
 * Claude Code outside Taskdesk (a terminal on this computer) uses the store too: ~/.claude/settings.json's
 * autoMemoryDirectory points at it. Only when it is unset or one of Claude Code's own folders (never another folder the
 * person chose). The settings file before goes to settings.json.before-taskdesk-memory once.
 * Returns { changed, from }.
 */
export function adoptClaude({ home = os.homedir(), store = STORE_SETTING } = {}) {
  const file = path.join(home, '.claude', 'settings.json')
  const settings = readJson(file, null)
  if (settings === null && fs.existsSync(file)) return { changed: false, from: null, why: 'settings.json is not valid JSON' }
  const s = settings ?? {}
  const from = typeof s.autoMemoryDirectory === 'string' ? s.autoMemoryDirectory : null
  if (from === store || (from && path.resolve(expand(from, home)) === path.resolve(expand(store, home)))) return { changed: false, from }
  const own = !from || from === LEGACY || path.resolve(expand(from, home)) === path.resolve(home, '.claude', 'memory')
  if (!own) return { changed: false, from, why: 'autoMemoryDirectory points at a folder of your own; Taskdesk leaves it' }
  const backup = `${file}.before-taskdesk-memory`
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup)
  writeAtomic(file, `${JSON.stringify({ ...s, autoMemoryDirectory: store }, null, 2)}\n`)
  return { changed: true, from }
}

// ---------- the command line (`taskdesk memory <op> --json`, input as JSON on stdin) ----------

/** One operation for the server (server/memory.ts). Every answer is JSON-safe. */
export function runOp(op, input = {}, { home = os.homedir(), dir = null } = {}) {
  const store = new Store(dir ? expand(dir, home) : storeDir(home))
  switch (op) {
    case 'list':
      return { dir: store.dir, notes: store.notes().map(({ body, ...n }) => n), lint: store.lint({ home }), trash: store.trash().slice(0, 50) }
    case 'get':
      return store.get(input.name)
    case 'search':
      return store.search(input.query ?? '', { limit: input.limit, project: input.project ?? null })
    case 'brief':
      return store.brief({ project: input.project ?? null, budget: input.budget })
    case 'save':
      return store.save(input)
    case 'forget':
      return store.forget(input.name)
    case 'restore':
      return store.restore(input.name)
    case 'reindex':
      return { index: store.reindex() }
    case 'lint':
      return store.lint({ home })
    case 'import': {
      const res = importClaude({ home, store })
      if (input.adopt) res.adopt = adoptClaude({ home })
      return res
    }
    default:
      throw new Error(`unknown memory operation: ${op}`)
  }
}

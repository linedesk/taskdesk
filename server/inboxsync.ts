// The Inbox's sync in code (docs/inbox.md, "Sync"): every 2 minutes Taskdesk reads each person's Gmail and Slack
// channels itself, with their own connectors' sign-ins, and writes the threads into their Inbox. No agent, no model
// call: the reading is the kit's `taskdesk inbox-sync` (kit/lib/inboxsync.mjs), run as the person on a shared server
// (it reads their token files and keys), in this process elsewhere. Each channel keeps its cursor (`source.sync`), so a
// run reads only what is new. A new message from someone else starts that conversation's session (research in
// routes/inbox.ts), as before; automatic mail (notifications, newsletters that reach the inbox) comes as FYI and
// starts nothing. TASKDESK_INBOX_SYNC=off turns it off; TASKDESK_INBOX_SYNC_MS sets the interval (default 2 minutes).
import { readable, runSync, type Readable, type SyncResult, type SyncSource } from '../kit/lib/inboxsync.mjs';
import { readInbox, setSourceSync, upsertThread } from './inbox.ts';
import { kitJson } from './kit.ts';
import { getPerson, isMultiplayer, listPeople } from './people.ts';
import type { InboxSource } from '../web/inbox-rules.ts';

export const syncOn = (env: NodeJS.ProcessEnv = process.env) => env.TASKDESK_INBOX_SYNC !== 'off';
export const syncEvery = (env: NodeJS.ProcessEnv = process.env) => Math.max(30_000, Number(env.TASKDESK_INBOX_SYNC_MS) || 120_000);

/** The channels a run reads: mail and Slack with a connector; one the kit found no adapter for waits until its
 *  connector changes. Pure, tested. */
export function syncSources(sources: InboxSource[]): SyncSource[] {
  return sources
    .filter((s) => s.connector && (s.channel === 'email' || s.channel === 'slack'))
    .filter((s) => !(s.sync?.unsupported && s.sync.connector === s.connector))
    .map((s) => ({ id: s.id, channel: s.channel, connector: s.connector, account: s.account, ...(s.sync?.cursor ? { cursor: s.sync.cursor } : {}) }));
}

/** Runs the kit as the person (shared server) or here (this computer's one person). */
async function kit(person: string | null, input: Record<string, unknown>): Promise<unknown> {
  if (isMultiplayer()) {
    const p = person ? getPerson(person) : undefined;
    if (!p) throw new Error('no such person');
    return kitJson(p, ['inbox-sync'], { stdin: JSON.stringify(input), timeoutMs: 110_000 });
  }
  return input.list ? readable() : runSync(input as { sources: SyncSource[] });
}

/** The person's connectors the Inbox can read, not yet added as a channel (one click in the Inbox page). */
export async function readableConnectors(person: string | null): Promise<Readable[]> {
  const r = (await kit(person, { list: true })) as { connectors?: Readable[] };
  const have = new Set(readInbox(person).sources.map((s) => `${s.channel}|${s.connector ?? ''}|${s.account.toLowerCase()}`));
  return (r.connectors ?? []).filter((c) => !have.has(`${c.channel}|${c.connector}|${c.account.toLowerCase()}`));
}

/**
 * Writes one run's results into the Inbox: the threads (merged by message id), each channel's cursor and state.
 * Returns the threads with a new message from someone else that need their session (not automatic mail).
 */
export function applyResults(person: string | null, results: SyncResult[], now = Date.now()): string[] {
  const research: string[] = [];
  const sources = readInbox(person).sources;
  for (const r of results) {
    const src = sources.find((s) => s.id === r.id);
    if (!src) continue;
    if (!r.ok) {
      setSourceSync(person, r.id, { ...src.sync, at: now, ok: false, error: r.error ?? 'failed', unsupported: r.unsupported || undefined, connector: src.connector });
      continue;
    }
    for (const t of r.threads ?? []) {
      const before = readInbox(person).threads.find((x) => x.source === src.id && x.ext === t.ext);
      try {
        const up = upsertThread(person, {
          source: src.id,
          ext: t.ext,
          subject: t.subject,
          url: t.url,
          people: t.people,
          messages: t.messages,
          // Automatic mail: FYI when new, and it never opens a thread the person closed.
          ...(t.auto ? { state: before ? before.state : 'fyi' } : {}),
        });
        if (up.incoming && !t.auto) research.push(up.id);
      } catch (e) {
        console.error(`[inbox-sync] ${src.id} ${t.ext}: ${(e as Error).message}`);
      }
    }
    setSourceSync(person, r.id, { cursor: r.cursor ?? src.sync?.cursor, at: now, ok: true, connector: src.connector });
  }
  return research;
}

const running = new Set<string>();

/** One run for one person: read every channel, write the threads, start the sessions of new messages. */
export async function syncPerson(person: string | null, research: (person: string | null, threadId: string) => Promise<unknown>): Promise<void> {
  const k = person ?? '';
  if (!syncOn() || running.has(k)) return;
  const sources = syncSources(readInbox(person).sources);
  if (!sources.length) return;
  running.add(k);
  try {
    const out = (await kit(person, { sources })) as { results?: SyncResult[] };
    for (const id of applyResults(person, out.results ?? [])) await research(person, id).catch((e: Error) => console.error(`[inbox-sync] research ${id}: ${e.message}`));
  } catch (e) {
    console.error(`[inbox-sync] ${person ?? 'this computer'}: ${(e as Error).message}`);
  } finally {
    running.delete(k);
  }
}

/** Every person's channels, every 2 minutes (first run 20 s after the start). */
export function startInboxSync(research: (person: string | null, threadId: string) => Promise<unknown>) {
  if (!syncOn()) return;
  const all = () => {
    const people = isMultiplayer() ? listPeople().map((p) => p.id) : [null];
    for (const p of people) void syncPerson(p, research);
  };
  setTimeout(all, 20_000).unref();
  setInterval(all, syncEvery()).unref();
}

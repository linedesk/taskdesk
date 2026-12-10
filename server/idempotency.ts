// Sends the phone apps may repeat (docs/mesh.md, "Requests and the connection"): a phone that lost the answer to a
// send (a new task, a reply, an action) on a network switch or while the Taskdesk network's node starts again sends
// the same request once more with the same `Idempotency-Key`. The first request's answer is kept for a while and the
// repeat gets that answer instead of doing the thing a second time (a second task, the reply twice). A repeat that comes
// while the first still runs waits for it.
//
// Kept in memory only: a repeat comes within seconds or minutes, and a restart between the two is rare; a new task's
// own id (routes/tasks.ts, "the same id again is the same request") still covers that case for new tasks.
import type http from 'node:http';

/** The header the apps send (the name Go's http.Transport and the IETF draft use too). */
/** Set on every answer of the phone listener: this server dedups sends with an Idempotency-Key. */
export const IDEMPOTENT_SERVER_HEADER = 'x-taskdesk-idempotent';
export const IDEMPOTENCY_HEADER = 'idempotency-key';
/** How long an answer is kept: the apps reuse a key for at most 10 minutes (ios API.swift, android Api.kt). */
export const KEEP_MS = 15 * 60_000;
/** At most this many answers are kept (the oldest go first). */
export const MAX_KEPT = 2000;
/** Bigger answers are not kept (a repeat then runs again). The answers of sends are small JSON. */
export const MAX_BODY = 512 * 1024;

type Answer = { status: number; headers: Record<string, string>; body: Buffer };
type Entry = { at: number; answer?: Answer; waiting: Promise<Answer | null> };

const kept = new Map<string, Entry>();

/** A key the apps may send: 8 to 128 characters of letters, digits and `-_:.`. Anything else is ignored. */
export function validKey(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_:.-]{8,128}$/.test(v);
}

function sweep(now: number) {
  for (const [k, e] of kept) {
    if (now - e.at < KEEP_MS && kept.size <= MAX_KEPT) break; // Map keeps insertion order: the oldest come first
    kept.delete(k);
  }
}

/** Tests only. */
export function resetIdempotency() {
  kept.clear();
}

/**
 * Runs `handle` once per (who, method, path, key). `who` names the caller (the person, or "" single-user), so one
 * person's key never answers another's request. Without a valid key, or for GET/HEAD, `handle` just runs.
 * A repeat of a finished request gets the kept answer (with `Idempotent-Replay: true`); a repeat of a running one
 * waits for it first. A first request whose handler sent no answer (it threw) is forgotten, so a repeat runs again.
 */
export async function idempotent(who: string, req: http.IncomingMessage, res: http.ServerResponse, handle: () => Promise<unknown> | unknown, now = Date.now()): Promise<void> {
  const method = req.method ?? 'GET';
  const key = req.headers[IDEMPOTENCY_HEADER];
  if (method === 'GET' || method === 'HEAD' || !validKey(key)) {
    await handle();
    return;
  }
  sweep(now);
  const id = `${who}\n${method}\n${(req.url ?? '').split('?')[0]}\n${key}`;
  let have = kept.get(id);
  if (have && now - have.at >= KEEP_MS && have.answer) {
    kept.delete(id);
    have = undefined;
  }
  if (have) {
    const answer = have.answer ?? (await have.waiting);
    if (answer) return replay(res, answer);
    // The first one ended without an answer worth keeping: run this one (it is the first now).
  }
  let done: (a: Answer | null) => void = () => {};
  const entry: Entry = { at: now, waiting: new Promise((r) => (done = r)) };
  kept.set(id, entry);
  const answer = capture(res);
  try {
    await handle();
  } catch (e) {
    // The caller answers the error itself; a repeat runs again.
    kept.delete(id);
    done(null);
    throw e;
  }
  const a = await answer;
  if (a) entry.answer = a;
  else kept.delete(id);
  done(a);
}

function replay(res: http.ServerResponse, a: Answer) {
  res.writeHead(a.status, { ...a.headers, 'idempotent-replay': 'true', 'content-length': String(a.body.length) });
  res.end(a.body);
}

/** What the handler writes into `res`, once it ended it (null: too big, or it never ended). */
function capture(res: http.ServerResponse): Promise<Answer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    const write = res.write.bind(res) as (...a: unknown[]) => boolean;
    const end = res.end.bind(res) as (...a: unknown[]) => http.ServerResponse;
    const add = (chunk: unknown, enc?: unknown) => {
      if (chunk === undefined || chunk === null || typeof chunk === 'function') return;
      const b = Buffer.isBuffer(chunk) ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk) : Buffer.from(String(chunk), typeof enc === 'string' ? (enc as BufferEncoding) : 'utf8');
      size += b.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(b);
    };
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      add(chunk, rest[0]);
      return write(chunk, ...rest);
    }) as typeof res.write;
    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      add(chunk, rest[0]);
      const out = end(chunk, ...rest);
      if (tooBig) return resolve(null), out;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        // The length is set again for the kept body; an encoding stays (the body is kept as it was sent).
        if (v === undefined || k === 'content-length' || k === 'date' || k === 'connection' || k === 'keep-alive') continue;
        headers[k] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      resolve({ status: res.statusCode, headers, body: Buffer.concat(chunks) });
      return out;
    }) as typeof res.end;
    // The handler threw before it answered (the caller answers 500 then, outside of this): nothing to keep.
    res.once('close', () => resolve(null));
  });
}

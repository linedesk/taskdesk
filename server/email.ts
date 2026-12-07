// Email: the person talks to their Taskdesk agent by email (channels.ts is the chat). The agent gets a mailbox of its
// own (any provider with IMAP and SMTP and an app password: Gmail, iCloud, Fastmail, GMX, …), set up in Settings ›
// Email. Taskdesk watches its inbox over IMAP (IDLE), so nothing needs a public address, and answers over SMTP in the
// same thread. Only addresses on the allowlist reach the agent, and only when the receiving provider confirmed the
// sender (DMARC, or DKIM/SPF of the From domain, in its Authentication-Results header): a From line alone is easy to
// fake. A new address joins by sending a one-time code. Every other mail stays unread and unanswered; auto-replies,
// mailing lists and bounces are never answered (no mail loops).
//
// Data per person: <data>/channels/email/<person>/config.json (the address, the allowlist, where to answer, the last
// mail seen) and secret.json (the password and the servers), 0600 in a 0700 folder. Routes: routes/channels.ts.
import fs from 'node:fs';
import path from 'node:path';
import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import nodemailer from 'nodemailer';
import { mediaServable } from './routes/media.ts';
import { addChannelApi } from './routes/channels.ts';
import { getPerson, isMultiplayer } from './people.ts';
import { botTaken, claimCode, dropCodes, inOrder, inbound, keyOf, linkCode, personOfKey, registerChannel, saveFile, say, store, type Channel } from './channels.ts';

type Server = { host: string; port: number; secure: boolean };
/** `to`: the address that wrote last (answers go there); `thread`: the mail they go under. */
type Config = {
  address: string | null;
  allow: string[];
  names?: Record<string, string>;
  to: string | null;
  thread: { id: string; refs: string[]; subject: string } | null;
  uidValidity: string | null;
  lastUid: number;
};
type Secret = { user: string; password: string; imap: Server; smtp: Server };
const files = store<Config, Secret>('email', () => ({ address: null, allow: [], to: null, thread: null, uidValidity: null, lastUid: 0 }));

export const emailAvailable = () => process.env.TASKDESK_EMAIL !== 'off' && process.env.TASKDESK_DEMO !== '1';
/** Tests only: the fake mail server has no TLS. */
const plainOk = () => process.env.TASKDESK_EMAIL_PLAIN === '1';

type State = 'off' | 'connecting' | 'connected' | 'error';
type Conn = { state: State; error?: string; stop: boolean; client?: ImapFlow };
const conns = new Map<string, Conn>();

const ADDRESS = /^[^\s@<>"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
export const isAddress = (a: unknown): a is string => typeof a === 'string' && ADDRESS.test(a.trim());
const lower = (a: string) => a.trim().toLowerCase();
const domainOf = (a: string) => lower(a).split('@')[1] ?? '';

/** The servers of the common providers, so the person types only the address and the app password. */
const PRESETS: { domains: RegExp; imap: string; smtp: Server }[] = [
  { domains: /^(gmail|googlemail)\.com$/, imap: 'imap.gmail.com', smtp: { host: 'smtp.gmail.com', port: 465, secure: true } },
  { domains: /^(icloud|me|mac)\.com$/, imap: 'imap.mail.me.com', smtp: { host: 'smtp.mail.me.com', port: 587, secure: false } },
  { domains: /^(fastmail\.(com|fm)|messagingengine\.com)$/, imap: 'imap.fastmail.com', smtp: { host: 'smtp.fastmail.com', port: 465, secure: true } },
  { domains: /^(yahoo\.[a-z.]+|ymail\.com)$/, imap: 'imap.mail.yahoo.com', smtp: { host: 'smtp.mail.yahoo.com', port: 465, secure: true } },
  { domains: /^gmx\.[a-z.]+$/, imap: 'imap.gmx.net', smtp: { host: 'mail.gmx.net', port: 587, secure: false } },
  { domains: /^web\.de$/, imap: 'imap.web.de', smtp: { host: 'smtp.web.de', port: 587, secure: false } },
];
/** Providers that switched off password sign-in for IMAP: say so instead of a failed login. */
const NO_PASSWORDS = /^(outlook|hotmail|live|msn)\.[a-z.]+$/;

export function serversFor(address: string, body: Record<string, unknown> = {}): { imap: Server; smtp: Server } {
  const d = domainOf(address);
  const num = (v: unknown, dflt: number) => (Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) < 65536 ? Number(v) : dflt);
  const host = (v: unknown) => (typeof v === 'string' && /^[a-z0-9.-]{1,253}$/i.test(v.trim()) ? v.trim() : '');
  // "host:port" in a host field: the port too.
  for (const k of ['imap', 'smtp'] as const) {
    const m = typeof body[`${k}Host`] === 'string' ? /^([^:\s]+):(\d{1,5})$/.exec((body[`${k}Host`] as string).trim()) : null;
    if (m) body = { ...body, [`${k}Host`]: m[1], [`${k}Port`]: m[2] };
  }
  if (host(body.imapHost) && host(body.smtpHost)) {
    const sp = num(body.smtpPort, 465);
    return { imap: { host: host(body.imapHost), port: num(body.imapPort, 993), secure: num(body.imapPort, 993) !== 143 }, smtp: { host: host(body.smtpHost), port: sp, secure: sp === 465 } };
  }
  if (NO_PASSWORDS.test(d)) throw new Error('Outlook and Hotmail no longer allow app passwords for mail programs. Use a mailbox at another provider (Gmail, iCloud, Fastmail, GMX, …).');
  const p = PRESETS.find((x) => x.domains.test(d));
  if (!p) throw new Error(`Taskdesk does not know the mail servers of ${d}. Add the IMAP and SMTP server (your provider's help pages name them).`);
  return { imap: { host: p.imap, port: 993, secure: true }, smtp: p.smtp };
}

// ---------- text ----------

/** Markdown as a plain-text mail: kept as it reads; links as "label (url)", images as their address. */
export function toEmail(md: string): string {
  return md
    .replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\(([^)]+)\)/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_m, label: string, url: string) => (label === url ? url : `${label} (${url})`))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** What the person wrote in a reply: without the quoted mail below it and without a signature. */
export function ownText(text: string): string {
  const lines = text.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    // "On Mon, 7 Dec 2026 at 22:01, Taskdesk <…> wrote:" (may wrap onto the next line), German "Am … schrieb …:",
    // Outlook's "-----Original Message-----" or "From: …" block, a signature ("-- ").
    const two = `${l} ${lines[i + 1] ?? ''}`;
    if (/^On .{4,200} wrote:\s*$/.test(l) || /^On .{4,200}$/.test(l) && /wrote:\s*$/.test(lines[i + 1] ?? '') || /^Am .{4,200} schrieb .{0,200}:\s*$/.test(l) || /^Am .{4,200}$/.test(l) && /schrieb.*:\s*$/.test(two)) break;
    if (/^-{2,}\s*(Original Message|Ursprüngliche Nachricht)\s*-{2,}\s*$/i.test(l) || /^_{10,}\s*$/.test(l)) break;
    if (/^-- ?$/.test(l)) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Whether the receiving provider confirmed that this mail comes from the From address's domain. Only the topmost
 * Authentication-Results header counts (the provider adds it on top; one lower down may come from the sender).
 */
export function senderVerified(results: string | undefined, from: string): boolean {
  if (!results) return false;
  const d = domainOf(from);
  const ar = results.replace(/\s+/g, ' ').toLowerCase();
  const sameOrSub = (x: string) => x === d || d.endsWith(`.${x}`) || x.endsWith(`.${d}`);
  if (/\bdmarc=pass\b/.test(ar) && /header\.from=([\w.-]+)/.test(ar) && sameOrSub(/header\.from=([\w.-]+)/.exec(ar)![1])) return true;
  if (/\bdmarc=pass\b/.test(ar) && !/header\.from=/.test(ar)) return true;
  for (const m of ar.matchAll(/\bdkim=pass\b[^;]*?header\.(?:d|i)=@?([\w.-]+)/g)) if (sameOrSub(m[1])) return true;
  for (const m of ar.matchAll(/\bspf=pass\b[^;]*?smtp\.mailfrom=(?:[^@;\s]*@)?([\w.-]+)/g)) if (sameOrSub(m[1])) return true;
  return false;
}

/** Mail no person wrote: auto-replies, lists, bounces. Never answered, so two robots cannot mail each other forever. */
export function isAutomatic(mail: Pick<ParsedMail, 'headers'>, from: string): boolean {
  const h = (k: string) => String(mail.headers.get(k) ?? '').toLowerCase();
  if (h('auto-submitted') && h('auto-submitted') !== 'no') return true;
  if (/^(bulk|list|junk|auto_reply)$/.test(h('precedence'))) return true;
  if (h('list-id') || h('list-unsubscribe') || h('x-autoreply') || h('x-autorespond') || mail.headers.has('x-auto-response-suppress') && /all|oof|autoreply/.test(h('x-auto-response-suppress'))) return true;
  return /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from);
}

// ---------- state ----------

export type EmailStatus = { available: boolean; state: State; bot: string | null; allow: string[]; names: Record<string, string>; linked: boolean; error?: string; code?: string; link?: string; until?: number };

const isLinked = (person: string | null) => !!files.secret(person) && files.read(person).allow.length > 0;

export function emailStatus(person: string | null): EmailStatus {
  const cfg = files.read(person);
  const c = conns.get(keyOf(person));
  return { available: emailAvailable(), state: c?.state ?? 'off', bot: cfg.address, allow: cfg.allow, names: Object.fromEntries(cfg.allow.map((a) => [a, cfg.names?.[a] ?? ''])), linked: isLinked(person), ...(c?.error ? { error: c.error } : {}) };
}

const live = (person: string | null) => conns.get(keyOf(person))?.state === 'connected' && isLinked(person) && !!files.read(person).to;

const imapClient = (sec: Secret) =>
  new ImapFlow({ host: sec.imap.host, port: sec.imap.port, secure: sec.imap.secure && !plainOk(), auth: { user: sec.user, pass: sec.password }, logger: false, ...(plainOk() ? { tls: { rejectUnauthorized: false }, doSTARTTLS: false } : {}), emitLogs: false } as ConstructorParameters<typeof ImapFlow>[0]);
const smtpClient = (sec: Secret) =>
  nodemailer.createTransport({ host: sec.smtp.host, port: sec.smtp.port, secure: sec.smtp.secure && !plainOk(), requireTLS: !sec.smtp.secure && !plainOk(), ignoreTLS: plainOk(), auth: { user: sec.user, pass: sec.password } });

/** Plain words for a failed sign-in (never the password, never the server's whole answer). */
function why(e: unknown, what: 'IMAP' | 'SMTP'): Error {
  const err = e as Error & { authenticationFailed?: boolean; responseCode?: number; code?: string };
  if (err.authenticationFailed || err.responseCode === 535 || err.code === 'EAUTH') return new Error(`The mailbox refused the password (${what}). Use an app password: your provider makes one in its security settings.`);
  if (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT' || err.code === 'ESOCKET') return new Error(`Taskdesk cannot reach the ${what} server (${err.code}). Check its name and port.`);
  if (/unexpected close|connection closed/i.test(err.message)) return new Error(`The ${what} server closed the connection. Check the address, the app password and the server name.`);
  return new Error(`${what}: ${err.message.slice(0, 200)}`);
}

/** Saves the mailbox (both servers checked first) and starts watching it. The person only. */
export async function setMailbox(person: string | null, body: Record<string, unknown>): Promise<EmailStatus> {
  if (!emailAvailable()) throw new Error('Email is off on this server (TASKDESK_EMAIL=off).');
  if (!isAddress(body.address)) throw new Error('Type the agent mailbox address, like agent@example.com.');
  const address = lower(body.address);
  const password = typeof body.password === 'string' ? body.password.replace(/\s+/g, '') : '';
  if (password.length < 4 || password.length > 200) throw new Error('Paste the app password of that mailbox.');
  const { imap, smtp } = serversFor(address, body);
  const user = typeof body.user === 'string' && body.user.trim() ? body.user.trim() : address;
  const sec: Secret = { user, password, imap, smtp };
  if (botTaken(files, person, (c) => c.address === address)) throw new Error('Someone else on this server connected this mailbox already. Use a mailbox of your own.');
  const c = imapClient(sec);
  try {
    await c.connect();
  } catch (e) {
    throw why(e, 'IMAP');
  } finally {
    await c.logout().catch(() => {});
  }
  try {
    await smtpClient(sec).verify();
  } catch (e) {
    throw why(e, 'SMTP');
  }
  stop(person);
  files.setSecret(person, sec);
  const was = files.read(person);
  // A new mailbox starts fresh: its old mail is never read as messages.
  files.write(person, { address, ...(was.address === address ? {} : { uidValidity: null, lastUid: 0, thread: null, to: null }) });
  void connect(person);
  await waitUp(person);
  return emailStatus(person);
}

/** A one-time code: the person mails it to the agent's address from the address that may write from then on. */
export function emailLink(person: string | null): EmailStatus {
  const cfg = files.read(person);
  if (!cfg.address || !files.secret(person)) throw new Error('Add the mailbox first.');
  const { code, until } = linkCode(person, 'email');
  return { ...emailStatus(person), code, until, link: `mailto:${cfg.address}?subject=${encodeURIComponent(code)}` };
}

/** Who may write (addresses); the person only. */
export function setEmailAllow(person: string | null, ids: unknown): EmailStatus {
  const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim());
  if (list.some((x) => !isAddress(x))) throw new Error('Type email addresses, like you@example.com.');
  files.write(person, { allow: [...new Set(list.map(lower))] });
  return emailStatus(person);
}

/** Forgets the mailbox and stops. */
export function emailUnlink(person: string | null): EmailStatus {
  stop(person);
  files.setSecret(person, null);
  files.write(person, { address: null, allow: [], names: {}, to: null, thread: null, uidValidity: null, lastUid: 0 });
  dropCodes(person, 'email');
  conns.delete(keyOf(person));
  return emailStatus(person);
}

function stop(person: string | null) {
  const c = conns.get(keyOf(person));
  if (!c) return;
  c.stop = true;
  void c.client?.logout().catch(() => c.client?.close());
}

async function waitUp(person: string | null) {
  for (let i = 0; i < 60; i++) {
    const s = conns.get(keyOf(person))?.state;
    if (s === 'connected' || s === 'error') return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

// ---------- the watch ----------

const MAX_MAIL = 30_000_000;

async function connect(person: string | null) {
  const key = keyOf(person);
  const sec = files.secret(person);
  if (!sec) return;
  const conn: Conn = { state: 'connecting', stop: false };
  conns.set(key, conn);
  let tries = 0;
  while (!conn.stop) {
    const client = imapClient(sec);
    conn.client = client;
    try {
      await new Promise<void>((resolve, reject) => {
        client.on('close', () => resolve());
        client.on('error', (e: Error) => reject(e));
        void (async () => {
          await client.connect();
          const box = await client.mailboxOpen('INBOX');
          const cfg = files.read(person);
          const validity = String(box.uidValidity);
          // First run, or the server renumbered the mailbox: start after what is there now.
          if (cfg.uidValidity !== validity) files.write(person, { uidValidity: validity, lastUid: Math.max(0, Number(box.uidNext) - 1) });
          conn.state = 'connected';
          conn.error = undefined;
          tries = 0;
          console.log(`[email] ${key}: watching ${cfg.address}`);
          const pull = () => inOrder(`email:${key}`, () => fetchNew(person, client)).catch((e) => console.error(`[email] ${key}: ${(e as Error).message}`));
          client.on('exists', () => void pull());
          await pull();
          // IDLE ends now and then (servers drop it after ~30 min): a NOOP every 5 min keeps the line checked.
          // A server without IDLE only tells about new mail at a command: then every 30 s.
          const every = client.capabilities.has('IDLE') ? 5 * 60_000 : 30_000;
          while (!conn.stop && client.usable) {
            await new Promise((r) => setTimeout(r, Number(process.env.TASKDESK_EMAIL_POLL_MS) || every).unref());
            if (client.usable) await client.noop().catch(() => {});
            if (client.usable) await pull();
          }
        })().catch(reject);
      });
    } catch (e) {
      if (conn.stop) break;
      const err = e as Error & { authenticationFailed?: boolean };
      if (err.authenticationFailed) {
        conn.state = 'error';
        conn.error = 'The mailbox refused the password. Add it again (an app password).';
        console.error(`[email] ${key}: password refused`);
        return;
      }
      conn.error = undefined;
    } finally {
      client.close();
    }
    if (conn.stop) break;
    conn.state = 'connecting';
    tries++;
    await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** Math.min(tries, 6))));
  }
  conn.state = 'off';
}

async function fetchNew(person: string | null, client: ImapFlow) {
  const cfg = files.read(person);
  if (!client.usable) return;
  const uids: number[] = [];
  for await (const m of client.fetch({ uid: `${cfg.lastUid + 1}:*` }, { uid: true, size: true }, { uid: true })) if (m.uid > cfg.lastUid) uids.push(m.uid);
  for (const uid of uids.sort((a, b) => a - b)) {
    const msg = await client.fetchOne(String(uid), { source: true, size: true }, { uid: true });
    files.write(person, { lastUid: uid });
    if (!msg || !msg.source || (msg.size ?? 0) > MAX_MAIL) continue;
    const mail = await simpleParser(msg.source);
    await onMail(person, mail).catch((e) => console.error(`[email] ${keyOf(person)}: ${(e as Error).message}`));
  }
}

/** The person this mail writes as: an allowed, confirmed sender, or one joining now with a code. */
function allowed(person: string | null, mail: ParsedMail, from: string, text: string): 'yes' | 'joined' | 'no' {
  const cfg = files.read(person);
  if (from === cfg.address) return 'no';
  const results = ([] as unknown[]).concat(mail.headers.get('authentication-results') ?? [])[0];
  if (!senderVerified(typeof results === 'string' ? results : undefined, from)) return 'no';
  const name = mail.from?.value[0]?.name ?? '';
  if (cfg.allow.includes(from)) {
    if (name && cfg.names?.[from] !== name) files.write(person, { names: { ...cfg.names, [from]: name } });
    return 'yes';
  }
  if (claimCode('email', person, text)) {
    files.write(person, { allow: [...cfg.allow, from], names: { ...cfg.names, [from]: name } });
    return 'joined';
  }
  return 'no';
}

const asCommand = (t: string) => (/^\/?(new|neu|stop|help|start)$/i.test(t.trim()) ? `/${t.trim().replace(/^\//, '').toLowerCase()}` : t);

async function onMail(person: string | null, mail: ParsedMail) {
  const key = keyOf(person);
  const from = lower(mail.from?.value[0]?.address ?? '');
  if (!from || isAutomatic(mail, from)) return;
  const subject = (mail.subject ?? '').trim();
  const body = ownText(mail.text ?? '');
  const who = allowed(person, mail, from, `${subject}\n${body}`);
  if (who === 'no') {
    console.log(`[email] ${key}: ignored a mail from a sender not on the allowlist or not confirmed by the provider`);
    return;
  }
  const id = mail.messageId ?? '';
  const refs = [...([] as string[]).concat(mail.references ?? []), ...(id ? [id] : [])].slice(-20);
  files.write(person, { to: from, thread: id ? { id, refs, subject: subject.replace(/^((re|aw|fwd?|wg)\s*:\s*)+/i, '') || 'Taskdesk' } : files.read(person).thread });
  if (who === 'joined') return say(person, 'Linked. This mail thread is your Taskdesk agent now: write or reply to start. "help" lists the commands.', [], { via: emailChannel });
  // A new thread's subject is part of what the person says; a reply's "Re: …" is not.
  const fresh = !mail.inReplyTo && subject && !/^TD-[0-9A-F]{8}$/i.test(subject);
  const text = body || (fresh ? subject : '');
  const got: string[] = [];
  let audio: Buffer | undefined;
  for (const a of mail.attachments ?? []) {
    if (a.related || a.size > 25_000_000) continue;
    if (!audio && /^audio\//.test(a.contentType)) audio = a.content;
    else got.push(saveFile(a.content, a.filename ?? `mail-${Date.now()}`, 'em'));
  }
  if (!text && !audio && !got.length) return;
  await inbound(person, 'email', { text: asCommand(fresh && body ? `${subject}\n\n${body}` : text), audio, files: got, native: { id } });
}

// ---------- the adapter ----------

export const emailChannel: Channel = {
  id: 'email',
  label: 'Email',
  available: emailAvailable,
  live,
  linked: isLinked,
  format: toEmail,
  maxLen: 60_000,
  commands: '"new" (as the whole mail) starts a fresh chat, "stop" stops what I am doing, "help" shows this',
  async send(person, msg) {
    const sec = files.secret(person);
    const cfg = files.read(person);
    if (!sec || !cfg.to || !cfg.address) return;
    let text = msg.parts.join('\n\n');
    if (msg.choices?.length) text += `\n\n${msg.choices.map((c, n) => `${n + 1}. ${c.label}`).join('\n')}\n\nAnswer with the number.`;
    const attachments = msg.media.filter((f) => mediaServable(f) && fs.statSync(f).size < 20_000_000).map((f) => ({ filename: path.basename(f), path: f }));
    const t = cfg.thread;
    const info = await smtpClient(sec).sendMail({
      from: cfg.address,
      to: cfg.to,
      subject: t ? `Re: ${t.subject}` : 'Your Taskdesk agent',
      text,
      attachments,
      // Answers stay in one thread; and they are marked as sent by a program, so the person's auto-reply stays quiet.
      ...(t ? { inReplyTo: t.id, references: t.refs } : {}),
      headers: { 'Auto-Submitted': 'auto-replied' },
    });
    if (info.messageId && t) files.write(person, { thread: { ...t, refs: [...t.refs, info.messageId].slice(-20) } });
  },
};
registerChannel(emailChannel);

/** Watches every saved mailbox (after a restart). */
export function startEmail() {
  if (!emailAvailable()) return;
  for (const k of files.people()) {
    const p = personOfKey(k);
    if (p === null || !isMultiplayer() || getPerson(p)) void connect(p);
  }
}

addChannelApi('email', {
  available: emailAvailable,
  status: emailStatus,
  setup: (person, body) => setMailbox(person, body),
  link: emailLink,
  allow: setEmailAllow,
  unlink: emailUnlink,
});

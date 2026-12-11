// The desktop app's own words in German (i18n.cjs): placeholders kept, every key the app uses has German, the tables
// (start page, network check, dialogs) come out translated, and English stays the source text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const i18n = require('./i18n.cjs');
const connect = require('./connect.cjs');
const netcheck = require('./netcheck.cjs');
const serverVersion = require('./serverversion.cjs');
const computerAgent = require('./computeragent.cjs');
const { setupPage } = require('./setuppage.cjs');
const install = require('./install.cjs');

const marks = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Every literal key the app's files pass to L(), h() (the pages), item() (menu) or role(r, …), with its file. */
function keysUsed() {
  const out = [];
  const lit = String.raw`(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|\x60([^\x60$]*)\x60)`;
  const re = new RegExp(String.raw`\b(?:L|h|item)\(\s*${lit}|\brole\('\w+',\s*${lit}`, 'g');
  for (const f of fs.readdirSync(__dirname).filter((f) => f.endsWith('.cjs') && !f.endsWith('.test.cjs'))) {
    const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
    for (const m of src.matchAll(re)) {
      const key = m.slice(1).find((x) => x !== undefined);
      out.push({ file: f, key: key.replace(/\\(.)/g, '$1') });
    }
  }
  return out;
}

test('German keeps every placeholder of its English key', () => {
  for (const [en, de] of Object.entries(i18n.DE)) assert.deepEqual(marks(de), marks(en), en);
});

test('tr: German, English fallback, placeholders filled', () => {
  assert.equal(i18n.tr('de', 'Change Server…'), 'Server wechseln …');
  assert.equal(i18n.tr('en', 'Change Server…'), 'Change Server…');
  assert.equal(i18n.tr('fr', 'Change Server…'), 'Change Server…');
  assert.equal(i18n.tr('de', 'Not a known key {x}', { x: 1 }), 'Not a known key 1');
  assert.equal(i18n.tr('de', 'Join {host}', { host: 'example.com' }), 'example.com beitreten');
  assert.equal(i18n.tr('en', 'Join {host}', {}), 'Join {host}');
  assert.equal(i18n.langOf('de'), 'de');
  assert.equal(i18n.langOf('xx'), 'en');
  assert.equal(i18n.esc('<a href="x">&</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
});

test('setLang: says when it changed; t follows it', () => {
  assert.equal(i18n.getLang(), 'en');
  assert.equal(i18n.setLang('de'), true);
  assert.equal(i18n.setLang('de'), false);
  assert.equal(i18n.t('Quit'), 'Beenden');
  assert.equal(i18n.setLang('nope'), true);
  assert.equal(i18n.getLang(), 'en');
  assert.equal(i18n.t('Quit'), 'Quit');
});

test('every key the app uses has German', () => {
  const used = keysUsed();
  assert.ok(used.length > 150, `found only ${used.length} keys: the scan is broken`);
  const missing = used.filter((u) => !(u.key in i18n.DE)).map((u) => `${u.file}: ${u.key}`);
  assert.deepEqual([...new Set(missing)], []);
});

// Texts the app keeps in tables and translates where it shows them: in German every one differs from its English.
function both(fn) {
  i18n.setLang('en');
  const en = fn();
  i18n.setLang('de');
  try {
    return { en, de: fn() };
  } finally {
    i18n.setLang('en');
  }
}
function translated(en, de, what) {
  for (const k of Object.keys(en)) {
    if (typeof en[k] !== 'string' || !/[a-z]{3}/.test(en[k])) continue;
    assert.notEqual(de[k], en[k], `${what}.${k} has no German: ${en[k]}`);
  }
}

test('the start page, the network check and the dialogs come out in German', () => {
  for (const kind of ['connecting', 'starting', 'noservice', 'meshdown', 'joining', 'offline', 'unreachable', 'error']) {
    const { en, de } = both(() => connect.pageState({ url: 'https://example.com', reason: { kind }, mac: false }));
    translated({ title: en.title, body: en.body }, { title: de.title, body: de.body }, kind);
  }
  for (const verdict of ['ok', 'offline', 'nointernet', 'dns', 'portal']) {
    const { en, de } = both(() => netcheck.textOf(verdict));
    translated(en, de, verdict);
  }
  for (const reason of ['tailscale', 'name', 'timeout', 'refused', 'tls', 'http', 'mesh', 'unknown']) {
    const { en, de } = both(() => netcheck.textOf('server', { reason, status: 502 }));
    translated(en, de, reason);
  }
  for (const url of ['http://127.0.0.1:5270', 'https://example.com']) {
    const { en, de } = both(() => serverVersion.oldServiceNotice(url, 404, null));
    translated({ message: en.message, detail: en.detail }, { message: de.message, detail: de.detail }, url);
  }
  for (const phase of ['ask', 'installing', 'failed']) {
    const { en, de } = both(() => install.installState({ phase }));
    translated({ title: en.title, body: en.body }, { title: de.title, body: de.body }, `install.${phase}`);
  }
  for (const [command, kind] of [['claude -p', 'spawn'], ['cua-driver mcp', 'spawn'], ['x', 'spawn'], ['f', 'action'], ['ls', 'run']]) {
    const { en, de } = both(() => computerAgent.confirmText({ task: { id: 't1' }, command, kind }));
    translated(en, de, command);
  }
});

test('the pages: English as before, German in German', () => {
  const state = connect.pageState({ url: 'https://example.com', reason: { kind: 'unreachable' }, mac: false });
  const html = (url) => decodeURIComponent(url.slice(url.indexOf(',') + 1));
  const pages = both(() => ({ start: html(connect.offlinePage(state)), setup: html(setupPage({ mode: 'start' })) }));
  assert.match(pages.en.start, /Retry now/);
  assert.match(pages.en.start, /'Trying again in \{n\} s'|"Trying again in \{n\} s"/);
  assert.match(pages.en.setup, /Make a setup token/);
  assert.match(pages.de.start, /Jetzt erneut versuchen/);
  assert.match(pages.de.start, /<html lang="de">/);
  assert.match(pages.de.setup, /Einrichtungs-Token erstellen/);
  assert.doesNotMatch(pages.de.setup, /Make a setup token/);
});

// keysUsed sees only literals passed to L()/h(): text a page's own script puts together, or a template string in
// main.cjs, never reaches it. The setup page's line about a server this app created and the menu items and dialogs
// about it were English in German that way.
test('the setup page script builds no English text of its own: its words come in translated', () => {
  const html = (url) => decodeURIComponent(url.slice(url.indexOf(',') + 1));
  const made = { mode: 'watch', token: 'tdc1_x', view: { phase: 'running', steps: [], server: {}, log: [], checks: {} }, made: { providerName: 'Hetzner', name: 'taskdesk', ip: '192.0.2.10', price: '€8.49' } };
  const script = html(setupPage(made)).split('<script>')[1];
  const english = [...script.matchAll(/'([A-Z][a-z]+ [a-z][^']*)'/g)].map((m) => m[1]);
  assert.deepEqual(english, []);
  const de = both(() => html(setupPage(made))).de;
  assert.match(de, /"madeAt":"Erstellt bei \{provider\}"/);
  assert.match(de, /"madeDelete":"Zum Löschen später: „Diesen Server löschen“ im Menü der App\."/);
});

test('main.cjs: menu items, dialogs and notifications go through L(), no English template of their own', () => {
  const src = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const raw = [...src.matchAll(/\b(?:label|message|detail|title|body):\s*(['"`])([A-Z][a-z]+ [a-z][^'"`]*)\1?/g)].map((m) => m[2]);
  assert.deepEqual(raw, []);
  const buttons = [...src.matchAll(/\bbuttons:\s*\[\s*['"`]/g)].map((m) => src.slice(m.index, m.index + 60));
  assert.deepEqual(buttons, []);
});

test('the setup page: every title, body and step label viewOf writes is one of its translated words', () => {
  const claim = require('./setupclaim.cjs');
  const { VIEW_WORDS, STOPPED } = require('./setuppage.cjs');
  const words = new Set(VIEW_WORDS);
  for (const k of [...VIEW_WORDS, STOPPED]) assert.notEqual(i18n.tr('de', k), k, `German for ${k}`);
  const now = 1_800_000_000_000;
  const base = { v: 1, id: 'x', steps: [], server: { meshHost: 'h.example.com' }, current: 'a line the server wrote' };
  const join = { code: 'taskdesk://join?control=https%3A%2F%2Fh.example.com&target=taskdesk.mesh.internal%3A80&key=k', until: now + 60_000 };
  const views = [
    claim.viewOf(null),
    claim.viewOf(base, { now, ended: 'tampered' }),
    claim.viewOf(base, { now, ended: 'gone' }),
    claim.viewOf({ ...base, expired: true }, { now }),
    claim.viewOf({ ...base, joined: true }, { now }),
    claim.viewOf({ ...base, join }, { now }),
    claim.viewOf({ ...base, join: { ...join, until: now - 1 } }, { now }),
  ];
  for (const v of views) {
    assert.ok(words.has(v.title), v.title);
    assert.ok(words.has(v.body), v.body);
  }
  // The server's own lines (the current step, a stop reason, an old release's note) are not the app's words.
  const running = claim.viewOf(base, { now });
  assert.ok(words.has(running.title) && running.body === 'a line the server wrote');
  assert.equal(claim.viewOf({ ...base, noReport: 'too old' }, { now }).body, 'too old');
  for (const s of claim.STEPS) {
    assert.ok(words.has(s.label), s.label);
    const v = claim.viewOf({ ...base, steps: [{ id: s.id, status: 'failed', text: 'apt broke' }] }, { now });
    assert.equal(v.title, STOPPED.replace('{what}', s.label));
    assert.equal(v.body, 'apt broke');
  }
  assert.ok(words.has(claim.viewOf({ ...base, noReport: 'too old' }, { now }).title));
});

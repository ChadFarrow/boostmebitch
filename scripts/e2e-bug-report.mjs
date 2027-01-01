// The bug report's two privacy rules (lib/bug-report.ts), end to end: a secret
// is refused wherever it sits in the typed text, and the page path names no
// Nostr entity. The report becomes a PUBLIC GitHub issue under the owner's name.
//
// Usage:
//   npm run dev                  # in another terminal
//   npm run e2e:bugreport [-- --headed --keep]
// Run it at most once a minute: section 2 spends the route's whole per-IP limit.
//
// WHY THIS EXISTS. `secretInReport` split the text on whitespace and tested the
// START of each token, so a key glued to other text — `"nsec":"nsec1…"`,
// `key=nsec1…`, `uri:nostr+walletconnect://…`, `sk:<64 hex>` — passed the modal
// AND the route, and was burnt on filing. `reportPath` elided `npub1` and
// `nprofile1` segments only, so `/stream/<naddr>` put the stream and its host's
// pubkey in a public issue. Full-code review, 2026-11-19, finding 15.
//
// PART 1 needs no server. It imports the SHIPPING module through the e2e
// resolve hook (lib/bug-report.ts has relative imports, so no check:* can load
// it) and replays every vector against `naive()`, the code before 2026-11-26.
//
// PART 2 drives the modal and the route in a real browser. Signed out, nothing
// reaches a relay. Every report goes to the REAL route as a dry run:
// scripts/cdp.mjs adds `X-Bug-Report-Dry-Run: 1` to each `/api/bug-report`
// fetch, and the route answers `{ dryRun: true }` after every check and files
// nothing, token or not. The keys here are generated per run and never used.
//
// ONE BOX (2027-01-01). The window asks what happened, and nothing else is typed.
// Part 1 also pins the issue: only the parts that are there, the text of an
// older tab's `expected` and `steps` kept, and bug.yml's labels the same words.
//
// WHO SENT IT (2026-12-04). Signed in, a checkbox that is OFF at open sends the
// profile name and npub. They reach a public issue under the owner's name, and
// the route takes any text there, so part 1 replays the hostile shapes (a
// leading @, a fence break, HTML, bidi, an nsec in place of an npub) against
// the shipping parse and body, and checks every one stays inside a fence.
// Part 2 checks the window signed out (no such checkbox), and its look: phone
// and desktop, light and dark, text at 200%, and a phone with the keyboard up
// (a faked `visualViewport`, as in e2e-keyboard.mjs: Chrome has no keyboard to
// raise). PART 3 signs in with throwaway keys against a relay on this machine
// (Chrome resolves no other host): nothing is sent until the box is ticked,
// and the tick starts no relay read. Every Send in parts 2 and 3 goes to a
// fetch stub in the page, so it spends none of the route's 3-a-minute limit
// and files nothing. SHOTS=<folder> saves a picture of each look.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
register('./e2e-resolve-hook.mjs', import.meta.url);

import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44 } from 'nostr-tools';
import { replayVectors } from './replay-vectors.mjs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';

const {
  secretInReport, reportPath, parseBugReport, bugReportBody, bugReportTitle,
  cleanSender, senderFromProfile, MAX_SENDER_CHARS,
} = await import('../lib/bug-report.ts');
const { looksLikeSecretKey } = await import('../lib/nostr/npub-input.ts');
const { wordlist } = await import('@scure/bip39/wordlists/english.js');

const t = checker();
const section = (n) => console.log(`\n${n}`);

const sk = generateSecretKey();
const NSEC = nip19.nsecEncode(sk);
const HEX = Buffer.from(sk).toString('hex');
const PK = getPublicKey(sk);
const NWC = `nostr+walletconnect://${PK}?relay=wss%3A%2F%2Frelay.example&secret=${HEX}`;
const NADDR = nip19.naddrEncode({ kind: 30311, pubkey: PK, identifier: 'e2e-stream' });
const NEVENT = nip19.neventEncode({ id: 'a'.repeat(64), author: PK });
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

// ---------------------------------------------------------------------------
section('1. The shipping module, against the code before 2026-11-26');
// ---------------------------------------------------------------------------
// naive(): the whitespace split and the two-prefix path rule, verbatim.
const BIP39 = new Set(wordlist);
function naiveSecret(text, typed = true) {
  let run = 0;
  for (const raw of text.split(/[\s,;]+/)) {
    const token = raw.replace(/^[^a-z0-9]+/i, '');
    if (!token) continue;
    if (looksLikeSecretKey(token)) return 'nsec';
    if (token.toLowerCase().startsWith('nostr+walletconnect:')) return 'nwc';
    if (!typed) continue;
    const bare = token.replace(/[^a-z0-9]+$/i, '');
    if (/^(?:0x)?[0-9a-f]{64}$/i.test(bare)) return 'hex';
    if (/^\d{1,2}[.):]?$/.test(bare)) continue;
    run = BIP39.has(bare.toLowerCase()) ? run + 1 : 0;
    if (run >= 12) return 'mnemonic';
  }
  return null;
}
const naivePath = (p) => p.split('/').map((s) => (/^(?:npub1|nprofile1)/i.test(s) ? '…' : s)).join('/');

const vectors = [
  // Glued to other text: every one passed before.
  { label: 'a JSON-glued nsec', kind: 'secret', args: [`{"nsec":"${NSEC}"}`], expect: 'nsec' },
  { label: 'key=nsec', kind: 'secret', args: [`my key=${NSEC} broke it`], expect: 'nsec' },
  { label: 'an nsec after a URL path', kind: 'secret', args: [`https://x.example/login/${NSEC}`], expect: 'nsec' },
  { label: 'an NWC string after a label', kind: 'secret', args: [`uri:${NWC}`], expect: 'nwc' },
  { label: 'an NWC string in JSON', kind: 'secret', args: [`{"nwc":"${NWC}"}`], expect: 'nwc' },
  { label: 'a hex key glued by a colon', kind: 'secret', args: [`sk:${HEX}`], expect: 'hex' },
  { label: 'a hex key glued by =', kind: 'secret', args: [`privkey=${HEX}`], expect: 'hex' },
  { label: 'a JSON-glued seed phrase', kind: 'secret', args: [`{"mnemonic":"${SEED}"}`], expect: 'mnemonic' },
  { label: 'a glued nsec in the SNAPSHOT (typed=false)', kind: 'secret', args: [`x:${NSEC}`, false], expect: 'nsec' },
  // Must still work: what was refused before is refused now, and ordinary text passes.
  { label: 'a bare nsec', kind: 'secret', args: [`here ${NSEC}`], expect: 'nsec', alsoNaive: true },
  { label: 'a quoted nsec', kind: 'secret', args: [`"${NSEC}"`], expect: 'nsec', alsoNaive: true },
  { label: 'a bare NWC string', kind: 'secret', args: [NWC], expect: 'nwc', alsoNaive: true },
  { label: 'a bare hex key', kind: 'secret', args: [HEX], expect: 'hex', alsoNaive: true },
  { label: 'a numbered seed list', kind: 'secret', args: [SEED.split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n')], expect: 'mnemonic', alsoNaive: true },
  { label: 'an npub is not a secret', kind: 'secret', args: [`my npub is ${nip19.npubEncode(PK)}`], expect: null, alsoNaive: true },
  { label: 'a nostr.build URL with a 64-hex name is not a secret', kind: 'secret', args: [`https://image.nostr.build/${HEX}.jpg did not load`], expect: null, alsoNaive: true },
  { label: 'an event link with a 64-hex id is not a secret', kind: 'secret', args: [`https://njump.me/e/${'b'.repeat(64)}`], expect: null, alsoNaive: true },
  { label: 'plain prose', kind: 'secret', args: ['The next song did not play after the screen locked, on my Pixel.'], expect: null, alsoNaive: true },
  { label: 'a word that contains nsec is not one', kind: 'secret', args: ['Insect1 mix is great'], expect: null, alsoNaive: true },
  { label: 'a 64-hex guid in the SNAPSHOT is not refused', kind: 'secret', args: [`/x/${HEX}`, false], expect: null, alsoNaive: true },
  // The page path.
  { label: '/stream/<naddr> is elided', kind: 'path', args: [`/stream/${NADDR}`], expect: '/stream/…' },
  { label: 'a nevent segment is elided', kind: 'path', args: [`/e/${NEVENT}`], expect: '/e/…' },
  { label: 'a percent-encoded nostr:naddr is elided', kind: 'path', args: [`/stream/nostr%3A${NADDR}`], expect: '/stream/…' },
  { label: '/npub/<npub> is elided', kind: 'path', args: [`/npub/${nip19.npubEncode(PK)}`], expect: '/npub/…', alsoNaive: true },
  { label: '/live/<npub> is elided', kind: 'path', args: [`/live/${nip19.npubEncode(PK)}`], expect: '/live/…', alsoNaive: true },
  { label: 'an ordinary path is kept', kind: 'path', args: ['/favorites'], expect: '/favorites', alsoNaive: true },
  { label: 'a playlist feed path is kept', kind: 'path', args: ['/feeds/playlists/abc.xml'], expect: '/feeds/playlists/abc.xml', alsoNaive: true },
];
const call = (which, v) => {
  try {
    if (v.kind === 'secret') return JSON.stringify(which === 'real' ? secretInReport(...v.args) : naiveSecret(...v.args));
    return JSON.stringify(which === 'real' ? reportPath(...v.args) : naivePath(...v.args));
  } catch (e) {
    return `threw: ${e.message}`;
  }
};
for (const v of vectors) t.equal(v.label, JSON.parse(call('real', v)), v.expect);
replayVectors({ vectors, invoke: call, fail: (m) => t.equal(m, true, false) });

// The route runs the same parse: a glued key in the typed text is refused, and
// the page it is sent is elided again (the POST is unauthenticated).
const parsed = parseBugReport({ answers: { happened: 'it broke' }, info: { page: `/stream/${NADDR}` } });
t.equal('parseBugReport elides a /stream/<naddr> page the client sent raw', parsed.ok && parsed.info.page, '/stream/…');
t.equal('parseBugReport refuses a glued nsec',
  parseBugReport({ answers: { happened: `{"nsec":"${NSEC}"}` } }).ok, false);

// ---------------------------------------------------------------------------
section('1b. Who sent it: one line, capped, refused if secret, always fenced');
// ---------------------------------------------------------------------------
const NPUB = nip19.npubEncode(PK);
// The text of a Markdown document OUTSIDE its code fences (CommonMark: a fence
// of N backticks is closed only by a line of N or more).
function outsideFences(md) {
  const out = [];
  let open = 0;
  for (const line of md.split('\n')) {
    const m = /^(`{3,})/.exec(line);
    if (!open && m) { open = m[1].length; continue; }
    if (open && new RegExp(`^\`{${open},}\\s*$`).test(line)) { open = 0; continue; }
    if (!open) out.push(line);
  }
  return out.join('\n');
}
const headings = (md) => md.split('\n').filter((l) => l.startsWith('### ')).map((l) => l.slice(4));
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

for (const [label, sender] of [
  ['a leading @', '@octocat'],
  ['a fence break, a line break and an @', '```\n@octocat\n``` <b>bold</b>'],
  ['HTML, a link and an issue reference', '<img src=x onerror=alert(1)> [x](https://evil.example) #1 org/repo#2'],
  ['bidi, a bell and a CRLF', 'Ann\u202Egnp.exe\u0007\r\n@octocat\u2028@octocat'],
]) {
  const p = parseBugReport({ answers: { happened: 'it broke' }, sender });
  t.equal(`a name with ${label} is taken`, p.ok, true);
  if (!p.ok) continue;
  t.equal('...as one line, with no control or bidi character', CONTROL_OR_BIDI.test(p.sender), false);
  const body = bugReportBody(p.answers, p.info, p.log, p.sender);
  const outside = outsideFences(body);
  t.equal('...and nothing of it is outside a fence in the issue',
    /[@<\[]|octocat|evil|org\/repo/.test(outside), false);
  t.equal('...and it is in the issue, under "Who sent it", marked not verified',
    body.includes(`### Who sent it\n`) && body.includes(p.sender) && body.includes('_Given by the reporter. Not verified._'), true);
  t.equal('...and never in the title', /octocat|evil|<img/.test(bugReportTitle(p.answers)), false);
}
{
  const p = parseBugReport({ answers: { happened: 'it broke' } });
  const body = p.ok ? bugReportBody(p.answers, p.info, p.log, p.sender) : '';
  t.equal('no name: the report is taken, as before', p.ok && p.sender, '');
  t.equal('...and the issue has only the part that is there', headings(body), ['What happened']);
  t.equal('...with no "not given" anywhere', /not given|chose not/i.test(body), false);
  const full = bugReportBody(p.answers, { site: 'x' }, ['00:00:00 m.play'], NPUB);
  t.equal('a full report: the snapshot, then the name, then the log', headings(full),
    ['What happened', 'App snapshot', 'Who sent it', 'Playback and payment log (UTC, oldest first)']);
  const old = parseBugReport({ answers: { happened: 'it broke', expected: 'the boost to send', steps: '1. open\n2. press' }, info: {}, log: [], sender: '' });
  const oldBody = old.ok ? bugReportBody(old.answers, old.info, old.log, old.sender) : '';
  t.equal('a tab from before the one box: both its answers are in the issue, under their old headings',
    { h: headings(oldBody), text: oldBody.includes('the boost to send') && oldBody.includes('2. press') },
    { h: ['What happened', 'What they expected', 'Steps to reproduce'], text: true });
  t.equal('...and a key in one of them is refused still',
    ['expected', 'steps'].map((k) => parseBugReport({ answers: { happened: 'x', [k]: NSEC } }).ok), [false, false]);
  const yml = readFileSync(new URL('../.github/ISSUE_TEMPLATE/bug.yml', import.meta.url), 'utf8');
  const labels = [...yml.matchAll(/^ {6}label: (.+)$/gm)].map((m) => m[1]);
  t.equal('bug.yml asks the same two things in the same words', labels, headings(full).slice(0, 2));
  t.equal('...and only the first is required', [...yml.matchAll(/required: (\w+)/g)].map((m) => m[1]), ['true', 'false']);
}
const parsedSender = (sender) => {
  const p = parseBugReport({ answers: { happened: 'it broke' }, sender });
  return p.ok ? { ok: true, sender: p.sender } : { ok: false, error: p.error };
};
t.equal('a blank name is "not given"', parsedSender(' \n\t '), { ok: true, sender: '' });
t.equal('a null name is "not given"', parsedSender(null), { ok: true, sender: '' });
t.equal('a name that is not a string is refused', parsedSender(42).ok, false);
t.equal(`a name of ${MAX_SENDER_CHARS} characters is taken`, parsedSender('x'.repeat(MAX_SENDER_CHARS)).ok, true);
t.equal('one character more is refused', parsedSender('x'.repeat(MAX_SENDER_CHARS + 1)), { ok: false, error: 'name too long' });
t.equal('an npub is taken', parsedSender(NPUB), { ok: true, sender: NPUB });
t.equal('an nsec in place of an npub is refused', parsedSender(NSEC).ok, false);
t.equal('...also glued to a label', parsedSender(`me:${NSEC}`).ok, false);
t.equal('an NWC string in the name is refused', parsedSender(`uri:${NWC}`.slice(0, MAX_SENDER_CHARS)).ok, false);
t.equal('a 64-hex key in the name is refused (the npub form is the way round it)', parsedSender(HEX).ok, false);
t.equal('the modal and the route refuse the same nsec', secretInReport(`\n\n\n${NSEC}`), 'nsec');
t.equal('cleanSender is idempotent', cleanSender(cleanSender(' a\u202E\r\nb ')), cleanSender(' a\u202E\r\nb '));
t.equal('an nsec split by a zero-width space is refused', parsedSender(`n\u200Bsec1${NSEC.slice(5)}`).ok, false);
t.equal('...and by a word joiner or a BOM', [`nse\u2060c1${NSEC.slice(5)}`, `\uFEFF${NSEC.slice(0, 9)}\uFEFF${NSEC.slice(9)}`].map((x) => parsedSender(x).ok), [false, false]);
t.equal('Unicode tag characters are deleted', parsedSender('Ann\u{E0041}\u{E0042}').sender, 'Ann');
t.equal('an emoji built with a zero-width joiner keeps it', parsedSender('👨\u200D👩').sender, '👨\u200D👩');

// "Include my Nostr name": the npub is never cut, the name is.
t.equal('no profile name: the npub alone', senderFromProfile(NPUB, undefined), NPUB);
t.equal('a blank profile name: the npub alone', senderFromProfile(NPUB, ' \n '), NPUB);
t.equal('a profile name that is a key: the npub alone', [NSEC, HEX, NWC, SEED].map((x) => senderFromProfile(NPUB, x)), [NPUB, NPUB, NPUB, NPUB]);
t.equal('a short name: "Name (npub)"', senderFromProfile(NPUB, 'Ann'), `Ann (${NPUB})`);
for (const [label, name] of [
  ['a long name', 'Ann the very long listener name '.repeat(10)],
  ['a long emoji name', '🎧👨‍👩‍👧'.repeat(40)],
  ['a name with a line break and backticks', '```\n@octocat\n```'],
]) {
  const v = senderFromProfile(NPUB, name);
  t.equal(`${label}: fits the cap, keeps the whole npub, is one clean line`, {
    fits: v.length <= MAX_SENDER_CHARS,
    npub: v.endsWith(` (${NPUB})`),
    clean: !CONTROL_OR_BIDI.test(v) && !LONE_SURROGATE.test(v),
    taken: parsedSender(v).ok,
  }, { fits: true, npub: true, clean: true, taken: true });
}

// ---------------------------------------------------------------------------
section('2. The modal and the route, in a real browser');
// ---------------------------------------------------------------------------
const APP = process.env.APP_URL ?? 'http://localhost:3000';
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
const browser2 = await launchChrome({ name: 'bugreport', args: ['--disable-gpu', '--window-size=1200,900'] });
const { page } = browser2;
const { send } = page;
const js = page.jsOrThrow;
await send('Page.enable'); await send('Runtime.enable');
// `/stream/<naddr>` has no header: there the report opens from the fullscreen
// player's own <AuthControl>, which needs a stream playing. The modal reads the
// path from `window.location` when it opens (`takeSnapshot`), so the page is
// opened where the trigger is and the address bar is moved to the stream's
// path first — the same input the modal reads on the stream page.
await send('Page.navigate', { url: `${APP}/favorites` }); await wait(8000);
await js(`(() => { history.replaceState(history.state, '', ${JSON.stringify(`/stream/${NADDR}`)}); return location.pathname; })()`);

const DIALOG = `[...document.querySelectorAll('[role="dialog"]')].find((d) => /Report a bug/.test(d.querySelector('h2')?.textContent ?? ''))`;
const opened = await js(`(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 400));
  const trigger = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /Sign in/.test(b.textContent));
  if (!trigger) return 'no trigger';
  trigger.click(); await tick();
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((b) => /Report a bug/.test(b.textContent));
  if (!item) return 'no item';
  item.click(); await tick();
  const d = ${DIALOG};
  if (!d) return 'no dialog';
  d.querySelector('details').open = true;
  return true;
})()`);
t.equal('the report modal opens with the address bar on /stream/<naddr>', opened, true);
const snap = await js(`(${DIALOG}).querySelector('details').textContent`);
t.equal('the snapshot the user is shown names the page as /stream/…', snap.includes('/stream/…'), true);
t.equal('...and carries no naddr', /naddr1/i.test(snap), false);

const typed = async (text) => js(`(async () => {
  const dlg = ${DIALOG};
  const ta = dlg.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  setter.call(ta, ${JSON.stringify(text)}); ta.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  const alert = dlg.querySelector('[role="alert"]')?.textContent ?? null;
  const btn = [...dlg.querySelectorAll('button')].find((b) => /^Send$/.test(b.textContent.trim()));
  return { alert, disabled: !!btn?.disabled };
})()`);
for (const [label, text, word] of [
  ['a JSON-glued nsec', `my app said {"nsec":"${NSEC}"}`, 'Nostr secret key'],
  ['a labelled NWC string', `uri:${NWC}`, 'wallet connection string'],
  ['a glued hex key', `sk:${HEX}`, 'hex secret key'],
]) {
  const r = await typed(text);
  t.equal(`the modal refuses ${label}, and says why`, r.alert?.includes(word), true);
  t.equal('...and SEND is disabled', r.disabled, true);
}
const clean = await typed('The stream page froze when I pressed play.');
t.equal('ordinary text clears the refusal', clean, { alert: null, disabled: false });

// One box to type in, app info on, its fold closed, and no name checkbox.
const windowJs = (dialog) => `(() => {
  const dlg = ${dialog};
  const name = dlg.querySelector('[data-include-name]');
  return {
    typed: dlg.querySelectorAll('textarea, input:not([type="checkbox"])').length,
    checks: [...dlg.querySelectorAll('input[type="checkbox"]')].map((c) => c.checked),
    name: name ? name.checked : null,
    saysPublic: /public/i.test(dlg.querySelector('#bug-report-public')?.textContent ?? ''),
  };
})()`;
t.equal('signed out: one box, app info ticked, no name checkbox, and it says reports are public',
  await js(windowJs(DIALOG)), { typed: 1, checks: [true], name: null, saysPublic: true });

// The route on its own: the modal is not the only client of an unauthed POST.
// The route takes 3 reports a minute per IP (`rateLimit(req, 'bug-report', 3)`),
// so three requests: two glued secrets and one clean report. The hex refusal is
// the same `parseBugReport` section 1 ran.
const statuses = await js(`(async () => {
  const post = async (happened, sender) => (await fetch('/api/bug-report', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ answers: { happened }, info: {}, log: [], sender }),
  })).status;
  return {
    nsec: await post(${JSON.stringify(`{"nsec":"${NSEC}"}`)}),
    nwc: await post(${JSON.stringify(`uri:${NWC}`)}),
    clean: await post('e2e: bug report privacy check', '@octocat'),
  };
})()`);
t.equal('the route refuses each glued secret (400) and takes clean text with a name as a dry run (200)',
  statuses, { nsec: 400, nwc: 400, clean: 200 });

// From here every Send goes to a stub in the page, which records the body and
// answers like the route. Nothing reaches the route, so nothing is filed and
// the per-IP limit the three POSTs above spent does not matter.
const STUB = `(() => {
  window.__bmbSent = [];
  const prev = window.fetch;
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url ?? '';
    if (!String(url).includes('/api/bug-report')) return prev(input, init);
    window.__bmbSent.push(String(init?.body ?? ''));
    return Promise.resolve(new Response(JSON.stringify({ number: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  };
  return 1;
})()`;
const pressSend = (dialog) => js(`(async () => {
  const dlg = ${dialog};
  [...dlg.querySelectorAll('button')].find((b) => /^Send$/.test(b.textContent.trim())).click();
  for (let i = 0; i < 40 && !window.__bmbSent.length; i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 400));
  const thanks = [...document.querySelectorAll('[role="dialog"] h2')].some((h) => /Thank you/.test(h.textContent));
  return { sent: window.__bmbSent, thanks };
})()`);
/** What the route would file for the body the modal sent. */
const filed = (raw) => {
  const p = parseBugReport(JSON.parse(raw));
  return p.ok ? { sender: p.sender, body: bugReportBody(p.answers, p.info, p.log, p.sender) } : { error: p.error };
};
await js(STUB);
{
  const r = await pressSend(DIALOG);
  t.equal('SEND posts one report, and the modal thanks the sender', { n: r.sent.length, thanks: r.thanks }, { n: 1, thanks: true });
  const sent = JSON.parse(r.sent[0] ?? '{}');
  t.equal('...with the one answer, the app info, and no name', {
    answers: sent.answers, info: Object.keys(sent.info ?? {}).length > 5, sender: sent.sender,
  }, { answers: { happened: 'The stream page froze when I pressed play.' }, info: true, sender: '' });
}

// App info off, and the looks. `/settings/help` has the same window.
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shoot = async (p, name) => {
  if (!SHOTS) return;
  const { data } = (await p.send('Page.captureScreenshot', { format: 'png' })).result;
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
// The keyboard is faked at its source only, before the app's own code runs.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  const on = new Set();
  const real = window.visualViewport;
  const box = { h: null, top: 0 };
  const fake = {
    get height() { return box.h ?? document.documentElement.clientHeight; }, get offsetTop() { return box.top; },
    get width() { return real.width; }, offsetLeft: 0, scale: 1,
    addEventListener: (_t, f) => on.add(f), removeEventListener: (_t, f) => on.delete(f),
  };
  Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true });
  window.__keyboard = (h, top = 0) => { box.h = h; box.top = top; [...on].forEach((f) => f()); };
})()` });
await send('Emulation.setFocusEmulationEnabled', { enabled: true });
const openFresh = async ({ width, height, mobile, theme = 'dark', text = 1 }) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });
  await send('Emulation.setTouchEmulationEnabled', { enabled: mobile });
  await js(`localStorage.setItem('bmb:theme', ${JSON.stringify(theme)})`);
  await send('Page.navigate', { url: `${APP}/settings/help` });
  await page.until(`!!document.querySelector('[data-menu-row="bug"]')`, 30000);
  await wait(1500);
  await js(STUB);
  await js(`document.documentElement.style.fontSize = '${16 * text}px'; document.querySelector('[data-menu-row="bug"]').click()`);
  await page.until(`!!(${DIALOG})`);
  await wait(500);
};
const lookJs = `(() => {
  const dlg = ${DIALOG};
  const d = dlg.getBoundingClientRect();
  const small = [...dlg.querySelectorAll('button, summary, label, textarea')].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width < 24 || r.height < 24;
  }).map((e) => e.textContent.trim().slice(0, 30));
  const vv = window.visualViewport;
  const foot = dlg.querySelector('[data-report-foot]').getBoundingClientRect();
  // Seen whole: on the screen above the keyboard, in the card, and not behind the sticky foot.
  const see = (e, end = foot.top) => { const r = e.getBoundingClientRect(); return r.top >= Math.max(vv.offsetTop, d.top) && r.bottom <= Math.min(end, vv.offsetTop + vv.height) + 0.5; };
  const x = dlg.querySelector('[data-modal-close-glyph]').getBoundingClientRect();
  const words = document.createRange(); words.selectNodeContents(dlg.querySelector('h2'));
  const send = [...dlg.querySelectorAll('button')].find((b) => /^Send$/.test(b.textContent.trim()));
  return {
    small,
    sideways: Math.max(dlg.scrollWidth - dlg.clientWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    title: see(dlg.querySelector('h2')), box: see(dlg.querySelector('textarea')), send: see(send, d.bottom),
    clearOfX: [...words.getClientRects()].every((r) => r.right <= x.left || r.top >= x.bottom || r.bottom <= x.top),
    caret: document.activeElement === dlg.querySelector('textarea'),
  };
})()`;
const PHONE = { width: 390, height: 844, mobile: true };
const fine = { small: [], sideways: 0, title: true, box: true, send: true, clearOfX: true };
for (const [name, where, caret] of [
  ['phone', PHONE, false],
  ['phone-light', { ...PHONE, theme: 'light' }, false],
  ['phone-text200', { ...PHONE, text: 2 }, false],
  ['desktop', { width: 1280, height: 800, mobile: false }, true],
  ['desktop-light', { width: 1280, height: 800, mobile: false, theme: 'light' }, true],
]) {
  await openFresh(where);
  await shoot(page, name);
  const look = await js(lookJs);
  t.equal(`${name}: title, box and SEND on the screen, 24x24 targets, nothing sideways, caret ${caret ? 'in the box' : 'waits for a tap'}`,
    look, { ...fine, caret });
}
for (const [name, where, height, top] of [
  ['keyboard', PHONE, 430, 0],
  ['keyboard-scrolled', PHONE, 430, 120],
  ['keyboard-small-phone', { width: 375, height: 667, mobile: true }, 340, 0],
  ['keyboard-text200', { ...PHONE, text: 2 }, 430, 0],
]) {
  await openFresh(where);
  await js(`(${DIALOG}).querySelector('textarea').focus(); window.__keyboard(${height}, ${top})`);
  await wait(400);
  await shoot(page, name);
  // At 200% text the window is taller than that: the box is scrolled to, and the title goes.
  t.equal(`${name}: with the keyboard up, ${where.text ? '' : 'the title, '}the whole box and SEND are above it`,
    await js(lookJs), { ...fine, title: !where.text, caret: true });
  await js(`(${DIALOG}).querySelector('textarea').blur(); window.__keyboard(null)`);
  await wait(400);
  t.equal(`...and the window has the whole screen again when it goes`,
    await js(`getComputedStyle((${DIALOG}).parentElement).paddingBottom`), where.text ? '32px' : '16px');
}
await openFresh(PHONE);
await js(`(${DIALOG}).querySelector('input[type="checkbox"]').click()`);
t.equal('app info off: SEND can be pressed', await typed('no app info, please'), { alert: null, disabled: false });
{
  const r = await pressSend(DIALOG);
  const sent = JSON.parse(r.sent[0] ?? '{}');
  t.equal('...and neither the snapshot nor the log leaves the browser', { info: sent.info, log: sent.log }, { info: {}, log: [] });
  t.equal('...so the issue is what happened, and nothing else', headings(filed(r.sent[0]).body), ['What happened']);
}
await browser2.close();

// ---------------------------------------------------------------------------
section('3. Signed in: "Include my Nostr name", phone and desktop');
// ---------------------------------------------------------------------------
// Two throwaway accounts behind one `window.nostr`, a relay on this machine,
// and Chrome resolving no other host, as e2e-account-switch does. A is a
// returning listener: the device holds A's kind:0 (`bmb:profile4:<pubkey>`,
// which the session restore puts on the identity), with a long, hostile name.
// The app reads kind:0 from the public relays only, which resolve to nothing
// here, so the cache is the profile the app "already has". B has none.
const account = (profile) => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  return { sk, pk, npub: nip19.npubEncode(pk), profile };
};
const HOSTILE_NAME = '@octocat ```\n<img src=x onerror=alert(1)>\n🎧 Ann the very long listener name, with more words';
const A = account({ display_name: HOSTILE_NAME, name: 'ann' });
const B = account(null);
const reqs = []; // every REQ filter the relay got
const relay = createRelay({ port: 0, log: null, onReq: (filters) => reqs.push(...filters) });
const PORT = await relay.ready;

const TRIGGER = `[...document.querySelectorAll('button[aria-haspopup="menu"]')].find((b) => /^Account:/.test(b.getAttribute('aria-label') || ''))`;
async function signedInPage(who, phone) {
  const b = await launchChrome({
    name: 'bugreport-signedin',
    args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  const p = b.page;
  const pjs = p.jsOrThrow;
  await p.send('Page.enable'); await p.send('Runtime.enable');
  // Every WebSocket the page opens and every frame it sends, to ANY relay: the
  // public ones resolve to nothing here, so the local relay's own REQ log
  // would not see a profile read aimed at them.
  const ws = { opened: [], sent: [] };
  await p.send('Network.enable');
  p.on((m) => {
    if (m.method === 'Network.webSocketCreated') ws.opened.push(m.params.url);
    if (m.method === 'Network.webSocketFrameSent') ws.sent.push(String(m.params.response?.payloadData ?? ''));
  });
  await p.send('Emulation.setDeviceMetricsOverride', phone
    ? { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }
    : { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await p.send('Runtime.addBinding', { name: 'bmbSigner' });
  p.on(async (m) => {
    if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'bmbSigner') return;
    const { rid, fn, args } = JSON.parse(m.params.payload);
    let out = null; let err = null;
    try {
      if (fn === 'getPublicKey') out = who.pk;
      else if (fn === 'signEvent') out = finalizeEvent(args[0], who.sk);
      else if (fn === 'nip44.encrypt') out = nip44.v2.encrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else if (fn === 'nip44.decrypt') out = nip44.v2.decrypt(args[1], nip44.v2.utils.getConversationKey(who.sk, args[0]));
      else err = `no such method ${fn}`;
    } catch (e) { err = String(e?.message ?? e); }
    await pjs(`window.__bmbResolve?.(${JSON.stringify(rid)}, ${JSON.stringify({ out, err })})`).catch(() => {});
  });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const waiting = new Map(); let n = 0;
    window.__bmbResolve = (rid, r) => { const q = waiting.get(rid); if (!q) return; waiting.delete(rid); r.err ? q.reject(new Error(r.err)) : q.resolve(r.out); };
    const call = (fn, ...args) => new Promise((resolve, reject) => { const rid = 'r' + (++n); waiting.set(rid, { resolve, reject }); window.bmbSigner(JSON.stringify({ rid, fn, args })); });
    window.nostr = {
      getPublicKey: () => call('getPublicKey'),
      signEvent: (e) => call('signEvent', e),
      nip44: { encrypt: (q, x) => call('nip44.encrypt', q, x), decrypt: (q, x) => call('nip44.decrypt', q, x) },
    };
  })();` });
  await p.send('Page.navigate', { url: `${APP}/manifest.json` });
  await p.until('document.readyState === "complete"');
  await pjs(`(() => { localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([`ws://127.0.0.1:${PORT}`]))});
    localStorage.setItem('bmb:npub', ${JSON.stringify(who.npub)});
    localStorage.setItem('bmb:signer', 'nip07');
    ${who.profile ? `localStorage.setItem('bmb:profile4:${who.pk}', ${JSON.stringify(JSON.stringify({ t: Date.now(), v: who.profile }))});` : ''}
    return 1; })()`);
  await p.send('Page.navigate', { url: `${APP}/` });
  t.equal(`${who.npub.slice(0, 12)}…: signed in`, await p.until(`!!${TRIGGER}`, 45000), true);
  return { b, p, pjs, ws };
}

const DIALOG3 = `[...document.querySelectorAll('[role="dialog"]')].find((d) => /Report a bug/.test(d.querySelector('h2')?.textContent ?? ''))`;
const openReport = (pjs) => pjs(`(async () => {
  const tick = () => new Promise((r) => setTimeout(r, 400));
  ${TRIGGER}.click(); await tick();
  const item = [...document.querySelectorAll('button')].find((b) => /^report a bug$/i.test(b.textContent.trim()));
  if (!item) return 'no item';
  item.click(); await tick();
  return ${DIALOG3} ? true : 'no dialog';
})()`);

for (const [who, phone, label] of [[A, true, 'A (profile name), phone'], [B, false, 'B (no profile), desktop']]) {
  const { b, p, pjs, ws } = await signedInPage(who, phone);
  if (who.profile) {
    // The profile the app restored on its own, before the modal opens.
    const loaded = await p.until(`(${TRIGGER}.getAttribute('aria-label') || '').includes('octocat')`, 30000);
    t.equal(`${label}: the app loaded the profile name`, loaded, true);
  } else {
    await wait(3000);
  }
  t.equal(`${label}: the report opens from the account menu`, await openReport(pjs), true);
  t.equal(`${label}: one box, app info on, and the name checkbox is there and OFF`,
    await pjs(windowJs(DIALOG3)), { typed: 1, checks: [true, false], name: false, saysPublic: true });
  await shoot(p, `signed-in-${phone ? 'phone' : 'desktop'}`);

  const sendNow = () => pjs(`(async () => {
    window.__bmbSent.length = 0;
    const dlg = ${DIALOG3};
    const ta = dlg.querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'e2e: signed-in report'); ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    [...dlg.querySelectorAll('button')].find((x) => /^Send$/.test(x.textContent.trim())).click();
    for (let i = 0; i < 40 && !window.__bmbSent.length; i++) await new Promise((res) => setTimeout(res, 100));
    await new Promise((r) => setTimeout(r, 400));
    [...document.querySelectorAll('[role="dialog"] button')].find((x) => x.textContent.trim() === 'Done')?.click();
    await new Promise((r) => setTimeout(r, 600));
    return window.__bmbSent[0] ?? null;
  })()`);
  await pjs(STUB);
  const unnamed = await sendNow();
  t.equal(`${label}: not ticked, no name and no npub leave the browser`,
    { sent: !!unnamed, named: /npub1|octocat/.test(unnamed ?? '') }, { sent: true, named: false });
  t.equal(`${label}: the report opens again`, await openReport(pjs), true);

  const before = reqs.length;
  const opened0 = ws.opened.length;
  const sent0 = ws.sent.length;
  const ticked = await pjs(`(async () => {
    const dlg = ${DIALOG3};
    const box = dlg.querySelector('[data-include-name]');
    const startedOff = !box.checked;
    const row = box.closest('label');
    const r = row.getBoundingClientRect();
    row.click();
    await new Promise((res) => setTimeout(res, 1500));
    const dr = dlg.getBoundingClientRect();
    return { startedOff, on: box.checked, says: row.textContent, tall: r.height >= 44,
      inDialog: r.left >= dr.left - 0.5 && r.right <= dr.right + 0.5 && dlg.scrollWidth <= dlg.clientWidth,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  })()`);
  const kind0After = reqs.slice(before).filter((f) => (f.kinds ?? []).includes(0) && (f.authors ?? []).includes(who.pk));
  const kind0Frames = ws.sent.slice(sent0).filter((f) => /"REQ"/.test(f) && /"kinds":\[[^\]]*\b0\b/.test(f) && f.includes(who.pk));
  const { says, ...rest } = ticked;
  t.equal(`${label}: off again in a new window; a press anywhere on the line ticks it; 44 px tall, inside the card`,
    rest, { startedOff: true, on: true, tall: true, inDialog: true, pageOverflow: 0 });
  t.equal(`${label}: it says what becomes public, and beside what`, /public too, next to the app info/i.test(says) && says.includes(who.npub.slice(0, 8)) && (!who.profile || says.includes('octocat')), true);
  t.equal(`${label}: ...and the tick reads no profile from a relay (no kind:0 REQ sent, no socket opened)`,
    { relay: kind0After.length, frames: kind0Frames.length, sockets: ws.opened.length - opened0 },
    { relay: 0, frames: 0, sockets: 0 });
  t.equal(`${label}: (the frame watch works: the page sent frames before the tick)`, sent0 > 0, true);

  const named = await sendNow();
  const f = named ? filed(named) : { error: 'nothing sent' };
  t.equal(`${label}: the issue gets ${who.profile ? '"Name (npub)", the name cleaned and cut' : 'the npub alone'}`,
    f.sender, senderFromProfile(who.npub, who.profile?.display_name));
  t.equal(`${label}: ...inside a fence`, !!f.body && /npub1|octocat|<img/.test(outsideFences(f.body)), false);
  await b.close();
}
relay.close();

if (t.fails) {
  console.error(`\nBUG REPORT E2E FAILED (${t.fails})`);
  await exit(1);
}
console.log('\nBUG REPORT E2E OK');
await exit(0);

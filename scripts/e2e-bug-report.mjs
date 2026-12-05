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
// WHO SENT IT (2026-12-04). The report has an optional one-line name or npub
// that the listener types or fills with "Use my Nostr profile". It reaches a
// public issue under the owner's name, so part 1 replays the hostile shapes (a
// leading @, a fence break, HTML, bidi, an nsec in place of an npub) against
// the shipping parse and body, and checks every one stays inside a fence.
// Part 2 checks the box signed out (no profile button). PART 3 signs in with
// throwaway keys against a relay on this machine (Chrome resolves no other
// host): the box opens EMPTY, the button fills it from the profile the app
// already holds, and the press starts no relay read. Every Send in parts 2
// and 3 goes to a fetch stub in the page, so it spends none of the route's
// 3-a-minute limit and files nothing.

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
    body.includes(`### Who sent it\n`) && body.includes(p.sender) && body.includes('_Typed by the reporter. Not verified._'), true);
  t.equal('...and never in the title', /octocat|evil|<img/.test(bugReportTitle(p.answers)), false);
}
{
  const p = parseBugReport({ answers: { happened: 'it broke' } });
  const body = p.ok ? bugReportBody(p.answers, p.info, p.log, p.sender) : '';
  t.equal('no name: the report is taken, as before', p.ok && p.sender, '');
  t.equal('...and the issue says "Not given"', body.includes('### Who sent it\n_Not given._\n'), true);
  t.equal('the four headings bug.yml mirrors stay first, and the name comes before the log',
    headings(bugReportBody(p.answers, { site: 'x' }, ['00:00:00 m.play'], NPUB)),
    ['What happened', 'What they expected', 'Steps to reproduce', 'App snapshot', 'Who sent it', 'Playback and payment log (UTC, oldest first)']);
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

// "Use my Nostr profile": the npub is never cut, the name is.
t.equal('no profile name: the npub alone', senderFromProfile(NPUB, undefined), NPUB);
t.equal('a blank profile name: the npub alone', senderFromProfile(NPUB, ' \n '), NPUB);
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
  const btn = [...dlg.querySelectorAll('button')].find((b) => /Send report/.test(b.textContent));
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

// The name box. Signed out there is no profile to use, so no button.
const nameBoxJs = (dialog) => `(() => {
  const dlg = ${dialog};
  const input = dlg?.querySelector('input[type="text"]');
  const note = dlg?.querySelector('#bug-report-sender-note')?.textContent ?? '';
  const use = [...(dlg?.querySelectorAll('button') ?? [])].find((b) => /Use my Nostr profile/.test(b.textContent));
  return { box: !!input, value: input?.value ?? null, max: input?.maxLength ?? null,
    saysPublic: /public/i.test(note) && /GitHub/.test(note), button: !!use };
})()`;
t.equal('signed out: an empty name box, capped, that says it is public, and no profile button',
  await js(nameBoxJs(DIALOG)), { box: true, value: '', max: MAX_SENDER_CHARS, saysPublic: true, button: false });
const named = async (dialog, text) => js(`(async () => {
  const dlg = ${dialog};
  const input = dlg.querySelector('input[type="text"]');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(text)}); input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  const alert = dlg.querySelector('[role="alert"]')?.textContent ?? null;
  const btn = [...dlg.querySelectorAll('button')].find((b) => /Send report/.test(b.textContent));
  return { alert, disabled: !!btn?.disabled };
})()`);
{
  const r = await named(DIALOG, `me ${NSEC}`);
  t.equal('an nsec typed in the NAME box is refused, and the modal says why', r.alert?.includes('Nostr secret key'), true);
  t.equal('...and SEND is disabled', r.disabled, true);
  const hidden = await named(DIALOG, `n\u200Bsec1${NSEC.slice(5)}`);
  t.equal('an nsec split by a zero-width space in the name box is refused too', hidden.alert?.includes('Nostr secret key') && hidden.disabled, true);
  t.equal('an npub in the name box is fine', await named(DIALOG, NPUB), { alert: null, disabled: false });
}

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
  [...dlg.querySelectorAll('button')].find((b) => /Send report/.test(b.textContent)).click();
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
  const hostile = '@octocat ```x``` <b>hi</b>';
  t.equal('a hostile name can be typed', await named(DIALOG, hostile), { alert: null, disabled: false });
  const r = await pressSend(DIALOG);
  t.equal('SEND posts one report, and the modal thanks the sender', { n: r.sent.length, thanks: r.thanks }, { n: 1, thanks: true });
  const f = r.sent[0] ? filed(r.sent[0]) : { error: 'nothing sent' };
  t.equal('...with the name the person typed', f.sender, hostile);
  t.equal('...which the issue keeps inside a fence', !!f.body && /octocat|<b>/.test(outsideFences(f.body)), false);
}
await browser2.close();

// ---------------------------------------------------------------------------
section('3. Signed in: "Use my Nostr profile", phone and desktop');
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
  t.equal(`${label}: the name box is EMPTY at open, and the profile button is there`,
    await pjs(nameBoxJs(DIALOG3)), { box: true, value: '', max: MAX_SENDER_CHARS, saysPublic: true, button: true });

  const before = reqs.length;
  const opened0 = ws.opened.length;
  const sent0 = ws.sent.length;
  const pressed = await pjs(`(async () => {
    const dlg = ${DIALOG3};
    const btn = [...dlg.querySelectorAll('button')].find((x) => /Use my Nostr profile/.test(x.textContent));
    const r = btn.getBoundingClientRect();
    btn.click();
    await new Promise((res) => setTimeout(res, 1500));
    const input = dlg.querySelector('input[type="text"]');
    const ir = input.getBoundingClientRect();
    const dr = dlg.getBoundingClientRect();
    return { value: input.value, w: Math.round(r.width), h: Math.round(r.height),
      inDialog: ir.left >= dr.left - 0.5 && ir.right <= dr.right + 0.5,
      pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  })()`);
  const kind0After = reqs.slice(before).filter((f) => (f.kinds ?? []).includes(0) && (f.authors ?? []).includes(who.pk));
  const kind0Frames = ws.sent.slice(sent0).filter((f) => /"REQ"/.test(f) && /"kinds":\[[^\]]*\b0\b/.test(f) && f.includes(who.pk));
  t.equal(`${label}: the button fills the box with ${who.profile ? '"Name (npub)", the name cleaned and cut' : 'the npub alone'}`,
    pressed.value, senderFromProfile(who.npub, who.profile?.display_name));
  t.equal(`${label}: ...and the press reads no profile from a relay (no kind:0 REQ sent, no socket opened)`,
    { relay: kind0After.length, frames: kind0Frames.length, sockets: ws.opened.length - opened0 },
    { relay: 0, frames: 0, sockets: 0 });
  t.equal(`${label}: (the frame watch works: the page sent frames before the press)`, sent0 > 0, true);
  t.equal(`${label}: the button is at least 24×24, the box stays in the card, and the page does not scroll sideways`,
    { target: pressed.w >= 24 && pressed.h >= 24, inDialog: pressed.inDialog, overflow: pressed.pageOverflow },
    { target: true, inDialog: true, overflow: 0 });

  await pjs(STUB);
  await pjs(`(async () => {
    const ta = (${DIALOG3}).querySelector('textarea');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'e2e: signed-in report'); ta.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    return 1;
  })()`);
  const r = await (async () => {
    const out = await pjs(`(async () => {
      const dlg = ${DIALOG3};
      [...dlg.querySelectorAll('button')].find((x) => /Send report/.test(x.textContent)).click();
      for (let i = 0; i < 40 && !window.__bmbSent.length; i++) await new Promise((res) => setTimeout(res, 100));
      return window.__bmbSent;
    })()`);
    return out;
  })();
  const f = r[0] ? filed(r[0]) : { error: 'nothing sent' };
  t.equal(`${label}: the issue names the sender by npub`, !!f.sender && f.sender.includes(who.npub), true);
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

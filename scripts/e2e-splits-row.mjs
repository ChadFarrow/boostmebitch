// Drives the now-playing screen's splits row through a real music show, in a
// real browser, at phone and desktop width. Chad, 2026-12-07, iPhone, alpha:
// "Can the splits show the tracks splits when one is playing?" — then "You see
// it when you boost but I'd like to see it change as the VTS changes." At 34:41
// of The OnlyBoosts Social Hour Ep. 003 the player said "streaming … to Under
// the Ice" while the row under BOOST listed only the show's one recipient.
//
// WHAT IT PINS.
// 1. At each stop on the seek bar the row names who a boost pressed THERE pays:
//    the show before the first song and between songs, the song (its block
//    under "<song> gets 99%") and the show (under "<show> gets 1%") inside one.
// 2. The row agrees with the payment. At each stop BOOST is opened and its
//    preview cards are read: the song's names, then the show's, must be the
//    row's names, in the row's order. Nothing is sent.
// 3. It follows playback with no tap. Playing across Country Gin's end and
//    Under the Ice's start, the row moves song → show → song by itself, the
//    SAME element throughout, 44px tall in every state, so nothing under it
//    moves. A fee row keeps its `fee` stamp (WEBFIVEFOURTHREETWOONE, Wavlake).
// 4. The read's other states: with `/api/value-splits` held, a window says
//    "Checking splits…" and never lists the show as the answer; with it failing
//    (500), the row lists the show and says it could not read the song's split.
//
// NOTHING HERE PAYS OR PUBLISHES. Signed out; the only wallet is `WEBLN_PRESENT`
// (scripts/cdp.mjs), which refuses every call, so BOOST opens alone and no leg can
// leave. Send is never pressed. Streaming stays off: its settle would ask the
// payees' LNURL servers for invoices. The feed, its audio and the value splits
// come from the real network, because the report was about this real episode.
//
//   SITE_NOSTR_SK= npm run build && SITE_NOSTR_SK= npm run start
//   npm run e2e:splitsrow              (APP_URL=http://127.0.0.1:3107 for another port)

import { MINI_BAR, WEBLN_PRESENT, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOW_GUID = 'de0bcde8-964b-4d71-9280-85d0ca2682c8'; // The OnlyBoosts Social Hour
const EP_GUID = '42ef86a1-cc21-4e71-9cc9-ed4a6bb77c23';    // Ep. 003, 10 windows at 99%
const EP_URL = `${APP}/?podcast=${SHOW_GUID}&episode=${encodeURIComponent(EP_GUID)}`;
const SHOW_TITLE = 'The OnlyBoosts Social Hour';
const SHOW_NAMES = ['OnlyBoosts.social|onlyboosts@getalby.com'];

// The stops, from `/api/value-splits` for this episode on 2026-12-07.
// Country Gin 1904+141, Under the Ice 2047+210, WEBFIVEFOURTHREETWOONE 2504+249.
const STOPS = [
  { t: 50, kind: 'show', label: 'Splits to 1 recipient' },
  { t: 1950, kind: 'track', label: 'Splits: Country Gin', song: 'Country Gin',
    names: ['Strange Love|strangeloveofmusic@fountain.fm', 'MSP 2.0|musicsideproject@getalby.com', 'Podcastindex.org|podcastindex@getalby.com'] },
  { t: 2046, kind: 'show', label: 'Splits to 1 recipient' },
  { t: 2081, kind: 'track', label: 'Splits: Under the Ice', song: 'Under the Ice',
    names: ['Sara Jade|sarajademusic@strike.me', 'MSP 2.0|musicsideproject@getalby.com', 'Podcastindex.org|podcastindex@getalby.com'] },
  { t: 2400, kind: 'show', label: 'Splits to 1 recipient' },
  { t: 2600, kind: 'track', label: 'Splits: WEBFIVEFOURTHREETWOONE', song: 'WEBFIVEFOURTHREETWOONE', fee: true },
];

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`SITE_NOSTR_SK= npm run build && SITE_NOSTR_SK= npm run start\`.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({ name: 'splitsrow', args: ['--disable-gpu'], autoplay: true });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: WEBLN_PRESENT });

// ---- the value-splits read, held or failed on demand ---------------------------
let splitsMode = 'pass'; // 'pass' | 'hold' | 'fail'
const held = [];
page.on((m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  const { requestId } = m.params;
  if (splitsMode === 'hold') { held.push(requestId); return; }
  if (splitsMode === 'fail') {
    void send('Fetch.fulfillRequest', {
      requestId, responseCode: 500,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ error: 'e2e: value splits refused' })).toString('base64'),
    }).catch(() => {});
    return;
  }
  void send('Fetch.continueRequest', { requestId }).catch(() => {});
});
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/value-splits*', requestStage: 'Request' }] });

// ---- helpers ----------------------------------------------------------------
const ROW = `document.querySelector('[data-splits-row]')`;
const BOOST_DIALOG = `[...document.querySelectorAll('[role="dialog"]:not([data-fullscreen-player])')].find((d) => d.querySelector('input[inputmode="numeric"], input[type="number"]'))`;
const visible = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.offsetParent !== null)`;

const rowState = () => js(`(() => {
  const r = ${ROW}; if (!r) return null;
  const b = r.querySelector('button');
  return { kind: r.dataset.splitsRow, label: b.innerText.replace('▾', '').trim(),
    h: Math.round(b.getBoundingClientRect().height), open: b.getAttribute('aria-expanded') === 'true',
    box: Math.round(r.getBoundingClientRect().height) };
})()`);
/** The row's rows, as `name|address`, grouped under each heading. */
const rowGroups = () => js(`(() => {
  const r = ${ROW}; if (!r) return null;
  const names = (root) => [...root.querySelectorAll('li')].map((li) =>
    li.querySelector('.font-display').innerText.trim() + '|' + li.querySelector('.font-mono').innerText.trim());
  const groups = [...r.querySelectorAll('[data-splits-group]')];
  if (groups.length) return groups.map((g) => ({ heading: g.querySelector('p').innerText.trim(), names: names(g),
    fees: [...g.querySelectorAll('li .stamp')].map((s) => s.innerText.trim()) }));
  return [{ heading: null, names: names(r), note: r.querySelector('[data-splits-note]')?.innerText.trim() ?? null }];
})()`);
/** The open BOOST dialog's preview cards: title and `name|address` per row. */
const modalCards = () => js(`(() => {
  const d = ${BOOST_DIALOG}; if (!d) return null;
  return [...d.querySelectorAll('.card')].filter((c) => c.querySelector('ul[aria-live]')).map((c) => ({
    title: c.firstElementChild.innerText.trim(),
    names: [...c.querySelectorAll('li')].map((li) => {
      const t = li.querySelector('span.block.truncate');
      const parts = [...t.childNodes];
      const name = parts.slice(1, -1).map((n) => n.textContent).join('').trim();
      const addr = li.querySelector('.font-mono')?.textContent.trim() ?? name;
      return name + '|' + addr;
    }),
  }));
})()`);

/** The BOOST sheet's header: who it says the boost pays, before the press. */
const modalHeader = () => js(`(() => {
  const d = ${BOOST_DIALOG}; if (!d) return null;
  const h = d.querySelector('[data-boost-target]');
  const top = d.querySelector('h3')?.closest('div.p-5');
  const field = d.querySelector('input[inputmode="numeric"]');
  return {
    target: h?.dataset.boostTarget ?? null,
    stamp: (h ?? top)?.querySelector('.stamp')?.innerText.trim() ?? null,
    h3: d.querySelector('h3')?.innerText.trim() ?? null,
    artist: h?.querySelector('[data-boost-artist]')?.innerText.trim() ?? null,
    // A row's own words, without the line under it that names who shares it.
    shares: h ? [...h.querySelectorAll('[data-boost-shares] li')].map((li) => li.innerText.replace(li.querySelector('[data-boost-payees]')?.innerText ?? '', '').replace(/\\s+/g, ' ').trim()) : [],
    payees: h ? [...h.querySelectorAll('[data-boost-payees]')].map((p) => p.innerText.trim()) : [],
    // One line each, nothing pushed past the card: a long name ends in "…".
    sharesFit: h ? [...h.querySelectorAll('[data-boost-shares] li')].every((li) =>
      li.scrollWidth <= li.clientWidth && li.getBoundingClientRect().height - (li.querySelector('[data-boost-payees]')?.getBoundingClientRect().height ?? 0) < 2 * parseFloat(getComputedStyle(li).lineHeight)) : null,
    text: top?.innerText ?? '',
    aboveAmount: !!top && !!field && top.getBoundingClientRect().bottom <= field.getBoundingClientRect().top,
    sendDisabled: [...d.querySelectorAll('button')].find((b) => /^send /i.test(b.innerText.trim()))?.disabled ?? null,
  };
})()`);

async function seek(sec) {
  const done = await js(`(() => {
    const el = ${visible('input[aria-label="Seek"]')}; if (!el) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(${sec}));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!done) throw new Error('no visible seek bar');
}
const clickVisible = (sel) => js(`(() => { const e = ${visible(sel)}; if (!e) return false; e.click(); return true; })()`);
const position = () => js(`(() => { const el = ${visible('input[aria-label="Seek"]')}; return el ? Number(el.value) : null; })()`);

async function openPlayer() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js('localStorage.clear()');
  await send('Page.navigate', { url: EP_URL });
  await until('document.readyState === "complete"');
  // RESUME when the last section left a position behind: the page that was open
  // when `localStorage` was cleared writes it again as it unloads.
  const play = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.innerText.trim()))`;
  if (!(await until(`!!(${play})`, 60000))) throw new Error('the episode page never offered PLAY');
  await js(`(${play}).click()`);
  if (!(await until(`!!document.querySelector('${MINI_BAR}')`, 20000))) throw new Error('no mini bar after PLAY');
  await js(`document.querySelector('${MINI_BAR}').click()`);
  if (!(await until(`!!(${visible('input[aria-label="Seek"]')}) && Number((${visible('input[aria-label="Seek"]')}).max) > 0`, 30000))) {
    throw new Error('the fullscreen player never showed a seek bar with a duration');
  }
  if (!(await until(`!!(${ROW})`, 20000))) throw new Error('no splits row');
}
async function pause() {
  await clickVisible('button[aria-label="Pause"]');
  await until(`!(${visible('button[aria-label="Pause"]')})`, 5000);
}
async function playOn() {
  await clickVisible('button[aria-label="Play"]');
  await until(`!!(${visible('button[aria-label="Pause"]')})`, 10000);
}
async function setOpen(open) {
  const s = await rowState();
  if (s && s.open !== open) await js(`${ROW}.querySelector('button').click()`);
  await until(`${ROW}?.querySelector('button').getAttribute('aria-expanded') === '${open}'`, 3000);
}
/** Open the player's BOOST and type 100 sats, the minimum: the preview cards
 *  render only for an amount. Nothing is sent. `rows: false` = the window alone:
 *  while the payee is checked it lists nobody on purpose (#1017). */
async function openBoost({ rows = true } = {}) {
  const boost = `[...document.querySelectorAll('button')].find((b) => b.offsetParent !== null && b.title === 'Send a boost' && /BOOST/.test(b.innerText))`;
  await js(`(${boost})?.click()`);
  const field = `(${BOOST_DIALOG})?.querySelector('input[inputmode="numeric"]')`;
  if (!(await until(`!!(${field})`, 15000))) return false;
  await js(`(() => {
    const el = ${field};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '100');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  if (!rows) return until(`${field}?.value === '100'`, 5000);
  return until(`(${BOOST_DIALOG}).querySelectorAll('.card ul[aria-live] li').length > 0`, 15000);
}
async function closeBoost() {
  await js(`[...((${BOOST_DIALOG})?.querySelectorAll('button') ?? [])].find((b) => /^cancel$/i.test(b.innerText.trim()))?.click()`);
  return until(`!(${BOOST_DIALOG})`, 5000);
}

// ---- one pass per width ----------------------------------------------------
// SHOTS=<dir>: the review gate's screenshots (the reviewers open no browser),
// the first time each kind of stop is open in the player and in BOOST.
const shotTaken = new Set();
async function shot(name, label) {
  if (!process.env.SHOTS || shotTaken.has(`${name}|${label}`)) return;
  shotTaken.add(`${name}|${label}`);
  const { writeFileSync } = await import('node:fs');
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const file = `${name.split(' ')[0]}-${label}.png`;
  writeFileSync(`${process.env.SHOTS}/${file}`, Buffer.from((s.result ?? s).data, 'base64'));
}

async function pass(name, metrics, insets) {
  section(`== ${name} ==`);
  await send('Emulation.setDeviceMetricsOverride', metrics);
  await send('Emulation.setSafeAreaInsetsOverride', { insets: insets ?? {} });
  await send('Emulation.setTouchEmulationEnabled', { enabled: !!metrics.mobile, maxTouchPoints: metrics.mobile ? 5 : 0 });
  splitsMode = 'pass';
  await openPlayer();
  await pause();

  section(`${name} 1. collapsed: each stop names its target, the row never changes height`);
  // The row's BOX, not its top: its top is set by the title, chapter line and
  // BOOST above it (on a dev server a late font swap moved it 6px between two
  // stops), while what the row itself decides is how much room it takes, so
  // whether anything under it moves when a window starts or ends.
  const boxes = [];
  for (const s of STOPS) {
    await seek(s.t);
    const okLabel = await until(`${ROW}?.querySelector('button').innerText.includes(${JSON.stringify(s.label)})`, 10000);
    const st = await rowState();
    t.ok(`${name} @${s.t}: "${s.label}" (${s.kind})`, okLabel && st?.kind === s.kind, JSON.stringify(st));
    t.equal(`${name} @${s.t}: the row is 44px tall`, st?.h, 44);
    boxes.push(st?.box);
  }
  t.ok(`${name}: the row's box keeps one height across every stop (nothing under it moves)`,
    new Set(boxes).size === 1, JSON.stringify(boxes));

  section(`${name} 2. open: the rows are the boost's rows`);
  await setOpen(true);
  for (const s of STOPS) {
    await seek(s.t);
    await until(`${ROW}?.querySelector('button').innerText.includes(${JSON.stringify(s.label)})`, 10000);
    await wait(150);
    const groups = await rowGroups();
    if (s.kind === 'show') {
      t.equal(`${name} @${s.t}: one list, the show's`, groups?.map((g) => g.names), [SHOW_NAMES]);
    } else {
      t.equal(`${name} @${s.t}: headings`, groups?.map((g) => g.heading),
        [`${s.song} gets 99%`, `${SHOW_TITLE} gets 1%`]);
      if (s.names) t.equal(`${name} @${s.t}: the song's rows`, groups?.[0]?.names, s.names);
      t.equal(`${name} @${s.t}: the show's rows`, groups?.[1]?.names, SHOW_NAMES);
      if (s.fee) t.ok(`${name} @${s.t}: a fee recipient keeps its fee stamp`, groups?.[0]?.fees?.some((f) => /^fee$/i.test(f)), JSON.stringify(groups));
    }
    if (process.env.SHOTS) { await js(`${ROW}?.scrollIntoView({ block: 'center' })`); await wait(200); }
    await shot(name, `player-row-${s.kind}`);
    if (!(await openBoost())) { t.fail(`${name} @${s.t}: BOOST opened with a preview`); continue; }
    await wait(300);
    await shot(name, `boost-sheet-${s.kind}`);
    const cards = await modalCards();
    const rowNames = groups?.map((g) => g.names);
    t.equal(`${name} @${s.t}: BOOST pays exactly the row's names, in its order`, cards?.map((c) => c.names), rowNames);
    // The sheet heads itself with WHO the boost pays (2026-12-15), and its share
    // is the row's share: one function prints both (`trackSharePct`).
    const head = await modalHeader();
    t.ok(`${name} @${s.t}: the sheet's header is above the amount`, head?.aboveAmount, JSON.stringify(head));
    if (s.kind === 'track') {
      t.equal(`${name} @${s.t}: the header names the song`, [head?.target, head?.h3], ['song', s.song]);
      t.ok(`${name} @${s.t}: the header says the boost goes to the song playing now`,
        /BOOST THE SONG PLAYING NOW/i.test(head?.stamp ?? ''), head?.stamp);
      // The share line names the song as the header does: "<title> by <artist>"
      // once the artist is known (Chad, 2026-12-15), the title alone before.
      const by = /^by (.+)$/.exec(head?.artist ?? '')?.[1];
      t.equal(`${name} @${s.t}: the header's shares are the row's, with the sats of 100, the song named`, head?.shares,
        [`${s.song}${by ? ` by ${by}` : ''} gets 99% 99 sats`, `${SHOW_TITLE} gets 1% 1 sat`]);
      t.ok(`${name} @${s.t}: each share is one line inside the card`, head?.sharesFit, JSON.stringify(head?.shares));
      // Who shares the song, in the order of the card under the form.
      const sharers = (cards?.[0]?.names ?? []).map((n) => n.split('|')[0]);
      t.ok(`${name} @${s.t}: the line under the song names who shares it, the biggest first`, sharers.length < 2
        ? head?.payees.length === 0
        : head?.payees.length === 1 && head.payees[0].startsWith(`${sharers[0]} `) && head.payees[0].includes(sharers[1]), JSON.stringify([head?.payees, sharers]));
    } else {
      t.equal(`${name} @${s.t}: no song in the header`, head?.target, null);
      t.equal(`${name} @${s.t}: the header is the plain BOOST`, head?.stamp, '⚡ BOOST');
    }
    if (s.kind === 'track') {
      t.ok(`${name} @${s.t}: BOOST's cards are the song, then the show`,
        cards?.length === 2
        && cards[0].title.toLowerCase().includes(s.song.toLowerCase())
        && cards[1].title.toLowerCase() === SHOW_TITLE.toLowerCase(),
        JSON.stringify(cards?.map((c) => c.title)));
    }
    t.ok(`${name} @${s.t}: BOOST closed`, await closeBoost());
  }

  section(`${name} 3. playing across Country Gin's end into Under the Ice: no tap`);
  await setOpen(false);
  await seek(2041);
  await until(`${ROW}?.querySelector('button').innerText.includes('Country Gin')`, 10000);
  await js(`window.__splitsRow = ${ROW}`);
  await playOn();
  // A seek made while paused, on a file the element has not loaded, lands only
  // once playback starts: for a moment the seek bar reads 0 and the row shows
  // the show, as BOOST would pay then (`positionSec > 0`). That is the seek,
  // not the window boundary this section is about, so the trail starts once
  // the seek bar is back inside Country Gin. Seen on dev servers, flakily.
  for (let i = 0; i < 100 && !((await position()) >= 2040); i++) await wait(100);
  const seen = [];
  const trail = [];
  const heights = new Set();
  for (let i = 0; i < 120; i++) {
    const st = await rowState();
    const pos = await position();
    if (st) {
      heights.add(st.h);
      if (seen[seen.length - 1] !== st.label) { seen.push(st.label); trail.push(`${pos}s ${st.label}`); }
    }
    if (st?.label === 'Splits: Under the Ice') break;
    await wait(100);
  }
  await pause();
  t.equal(`${name}: the row moved song → show → song by itself`, seen,
    ['Splits: Country Gin', 'Splits to 1 recipient', 'Splits: Under the Ice']);
  console.log(`         ${trail.join('  →  ')}`);
  t.equal(`${name}: 44px tall throughout`, [...heights], [44]);
  t.ok(`${name}: the same element throughout (never unmounted)`,
    await js(`window.__splitsRow === ${ROW} && window.__splitsRow.isConnected`));
}

try {
  await pass('phone 393×852', { width: 393, height: 852, deviceScaleFactor: 3, mobile: true },
    { top: 59, left: 0, bottom: 34, right: 0 });

  section('phone 4. the read held, then failed');
  splitsMode = 'hold';
  held.length = 0;
  await openPlayer();
  await pause();
  await seek(2081);
  await until(`${ROW}?.dataset.splitsRow === 'pending'`, 10000);
  let st = await rowState();
  t.ok('held: inside a window the row says "Checking splits…"', st?.kind === 'pending' && st.label === 'Checking splits…', JSON.stringify(st));
  t.equal('held: 44px tall', st?.h, 44);
  await setOpen(true);
  t.equal('held: no rows listed as the answer', await js(`${ROW}.querySelectorAll('li').length`), 0);
  // The sheet opened now cannot know whom it pays yet: it says so at its top,
  // and Send waits (the money gate of `useActiveSplit`).
  t.ok('held: BOOST opens', await openBoost({ rows: false }));
  let head = await modalHeader();
  t.ok('held: the header says it is checking who the boost pays',
    /checking who this boost pays/i.test(head?.text ?? '') && head?.target === null, JSON.stringify(head));
  t.equal('held: Send waits', head?.sendDisabled, true);
  // Not the show either: its rows would read as the answer. With the amount typed, they are
  // all that the window leaves out.
  await wait(500);
  t.equal('held: with an amount typed, nobody is listed as paid', await js(`(${BOOST_DIALOG}).querySelectorAll('ul[aria-live] li').length`), 0);
  splitsMode = 'pass';
  for (const id of held.splice(0)) await send('Fetch.continueRequest', { requestId: id }).catch(() => {});
  t.ok('released: the row turns into the song', await until(`${ROW}?.dataset.splitsRow === 'track'`, 20000));
  t.ok('released: the header turns into the song',
    await until(`(${BOOST_DIALOG})?.querySelector('[data-boost-target="song"] h3')?.innerText.trim() === 'Under the Ice'`, 20000),
    JSON.stringify(await modalHeader()));
  t.ok('released: the window lists the song, then the show', await until(`[...(${BOOST_DIALOG}).querySelectorAll('.card')].filter((c) => c.querySelector('ul[aria-live] li')).length === 2`, 10000));
  t.equal('released: ...exactly the names of the row at this place', (await modalCards())?.map((c) => c.names), [STOPS[3].names, SHOW_NAMES]);
  t.ok('released: BOOST closed', await closeBoost());

  splitsMode = 'fail';
  await openPlayer();
  await pause();
  await seek(2081);
  await until(`${ROW}?.dataset.splitsRow === 'unread'`, 15000);
  st = await rowState();
  t.ok('failed: the row lists the show by count', st?.kind === 'unread' && st.label === 'Splits to 1 recipient', JSON.stringify(st));
  await setOpen(true);
  const g = await rowGroups();
  t.equal('failed: the show\'s rows', g?.[0]?.names, SHOW_NAMES);
  t.ok('failed: it says the song\'s split could not be read', /could not read this song/i.test(g?.[0]?.note ?? ''), JSON.stringify(g));
  t.ok('failed: BOOST opens', await openBoost());
  head = await modalHeader();
  t.ok('failed: the header says the show is paid, and why',
    head?.target === null && head.text.includes(`this boost pays ${SHOW_TITLE}`), JSON.stringify(head));
  t.ok('failed: BOOST closed', await closeBoost());
  splitsMode = 'pass';

  await pass('desktop 1440×900', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
} catch (e) {
  t.fail('the run threw', e?.stack ?? String(e));
}

t.equal('no page exceptions', exceptions, []);
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

// HARD DATA ON THE CARDS, LISTS, LIBRARY AND PLAYER: a 34-letter word, an emoji name, a 0 where a
// date or a length is missing, 1 sat, 1 recipient, a show with no episodes, text at 200%.
//
// Usage:
//   npm run e2e:server -- dev -p 4032 -H 127.0.0.1      (or build, then `start`)
//   APP_URL=http://127.0.0.1:4032 npm run e2e:harddata
//   ONLY=320,1280 runs those widths; SHOTS=<dir> also writes pictures, dark and light.
//
// WHY. Our pictures use kind data. With hard data a boost card lost the episode name, a title ran out
// of the full player, and a Library title took 14 lines (UI check, 2026-12-26). Each check here
// failed on that code.
//
// NOTHING LEAVES THE MACHINE. Every /api answer is written here, every relay socket goes to a relay in
// this process, Chrome resolves no other host, and the pages are signed out.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { createRelay } from './local-relay.mjs';

const APP = localAppUrl('http://127.0.0.1:4032');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start it as the header says.`);
const { SHOTS } = process.env;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const WIDTHS = (process.env.ONLY ?? '320,390,414,1280').split(',').map(Number);

const now = Math.floor(Date.now() / 1000);
const WORD = 'Donaudampfschifffahrtsgesellschaft'; // 34 letters, no place to break
const LONG = `${WORD}${WORD.toLowerCase()}`;
const LONG_TITLE = 'A Very Long Album Name That Goes On and On Through the Whole Evening Until Nobody Remembers Where It Began';
const guid = (n) => `bada5500-0000-4000-8000-${String(n).padStart(12, '0')}`;
const show = (n, title, extra = {}) => ({ id: 900700 + n, podcastGuid: guid(n), title, author: 'e2e', medium: 'podcast', url: `https://feeds.e2e.invalid/h${n}.xml`, ...extra });
const ep = (s, n, title, extra = {}) => ({ id: 9900 + s.id * 10 + n, guid: `hard-${s.id}-${n}`, podcastGuid: s.podcastGuid, feedId: s.id, title, description: 'e2e',
  enclosureUrl: `https://img.e2e.invalid/${n}.mp3`, enclosureType: 'audio/mpeg', duration: 3600, datePublished: now - 86400 * 40, ...extra });
const pays = (n) => ({ type: 'lightning', method: 'keysend', recipients: Array.from({ length: n }, (_, k) => ({ name: `Host ${k}`, type: 'node', address: `02${String(k).padStart(64, '0')}`, split: 1 })) });

const ORDINARY = show(1, 'Mere Mortals Podcast Conversations', { value: pays(1) });
const NAMES = show(2, `${WORD} ${WORD}`, { value: pays(2) });
const EMPTY = show(3, 'A Show With Nothing In It');
const EMPTY_ALBUM = show(4, 'An Album With Nothing On It', { medium: 'music' });
const EMOJI = show(5, '🎸 Emoji First');
// A show and songs of one word each, for BOOST ALL.
const SONGS = show(6, LONG, { value: pays(2) });
const WINDOWS = [0, 1, 2].map((i) => ({ startTime: i * 100, duration: 100, remotePercentage: 90, title: `${LONG}${i}`,
  remoteItem: { feedGuid: guid(30 + i), itemGuid: `song-${i}` }, value: pays(2) }));
const FEEDS = new Map([
  [SONGS, [ep(SONGS, 1, `Die ${LONG} und drei Lieder`, { value: pays(2), valueTimeSplits: WINDOWS })]],
  [ORDINARY, [
    ep(ORDINARY, 1, 'Episode 212: A New Way to Think About Value'),
    ep(ORDINARY, 2, 'No length', { duration: 0 }),
    ep(ORDINARY, 3, 'No date', { datePublished: 0, duration: 59 }),
    ep(ORDINARY, 4, '👩‍🚀 An emoji first'),
  ]],
  [NAMES, [ep(NAMES, 1, `Die ${LONG} und andere Geschichten`, { value: pays(2) })]],
  [EMPTY, []], [EMPTY_ALBUM, []], [EMOJI, [ep(EMOJI, 1, 'One')]],
]);
const api = (u) => {
  const q = (name) => u.searchParams.get(name);
  const hit = [...FEEDS].find(([s]) => [q('guid'), q('feedGuid'), q('url')].some((v) => v === s.podcastGuid || v === s.url) || q('id') === String(s.id));
  switch (u.pathname) {
    case '/api/by-guid': return hit ? { podcast: hit[0] } : null;
    case '/api/feed': return hit ? { podcast: hit[0], episodes: hit[1] } : null;
    case '/api/episode-by-guid': { const e = hit?.[1].find((x) => x.guid === q('itemGuid')); return e ? { episode: e } : null; }
    case '/api/value-splits': return { splits: [...FEEDS.values()].flat().find((e) => String(e.id) === q('episodeId'))?.valueTimeSplits ?? [] };
    case '/api/live-shows': return { items: [], unverifiedFeeds: 0, truncated: false };
    default: return null;
  }
};

const relay = createRelay({ port: 0, log: null });
const LIVE = `ws://127.0.0.1:${await relay.ready}`;
let sent = 0;
const boost = (s, e, sats, { client = 'e2e', link = '' } = {}) => {
  const note = finalizeEvent({ kind: 1, created_at: now - 60 - sent++, content: `boost ${sent}${link ? `\n\n${link}` : ''}`, tags: [
    ['t', 'boostagram'], ['amount', String(sats * 1000)], ['client', client],
    ['i', `podcast:guid:${s.podcastGuid}`], ['k', 'podcast:guid'], ['i', `podcast:item:guid:${e.guid}`, ...(link ? [link] : [])], ['k', 'podcast:item:guid'],
  ] }, generateSecretKey());
  relay.events.set(note.id, note);
  return note.id;
};
const N = {
  ordinary: boost(ORDINARY, FEEDS.get(ORDINARY)[0], 1),
  long: boost(NAMES, FEEDS.get(NAMES)[0], 1234567, { client: LONG }),
  card: boost(NAMES, FEEDS.get(NAMES)[0], 21, { link: 'https://fountain.fm/episode/e2eharddata' }),
};

const NO_WALLET = `nostr+walletconnect://${getPublicKey(generateSecretKey())}?relay=${encodeURIComponent(LIVE)}&secret=${Buffer.from(generateSecretKey()).toString('hex')}`;
const STORE = {
  'bmb:relays': JSON.stringify([LIVE]),
  'bmb:boosts:guest': JSON.stringify([{ uuid: 'e2e-hard', ts: Date.now() - 1000, podcastTitle: NAMES.title, episodeTitle: 'Episode 212: A New Way', sats: 1234567, legs: [] }]),
  'bmb:favorites:guest': JSON.stringify(Object.fromEntries([
    { id: 1, podcastGuid: guid(21), title: LONG_TITLE, author: 'e2e', medium: 'music', addedAt: 1700000000000 },
    { id: 2, podcastGuid: guid(22), title: '🎷 Sax First', author: 'e2e', medium: 'music', addedAt: 1700000000001 },
    { id: 3, podcastGuid: guid(23), title: LONG, medium: 'publisher', url: 'https://feeds.e2e.invalid/artist.xml', addedAt: 1700000000002 },
  ].map((f) => [f.podcastGuid, f]))),
  'bmb:favepisodes:guest': JSON.stringify({ single: { itemGuid: 'single', feedGuid: guid(24), title: LONG_TITLE, podcastTitle: 'Album', medium: 'music', addedAt: 1700000000003 } }),
};

const browser = await launchChrome({
  name: 'hard-data', outsideRelay: LIVE,
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});

async function run(width) {
  const lines = [`\n===== ${width} px =====`];
  const t = checker((l) => lines.push(l));
  const phone = width < 500;
  const page = await (await browser.openSpace()).openTab();
  const { send, js, until } = page;
  const errors = [];
  page.on(async (m) => {
    if (m.method === 'Runtime.exceptionThrown') errors.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
    if (m.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = m.params;
    const u = new URL(request.url);
    const body = u.pathname.startsWith('/api/') ? api(u) : null;
    await send('Fetch.fulfillRequest', { requestId, responseCode: body ? 200 : 404, responseHeaders: [{ name: 'content-type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(body ?? { error: 'e2e: not here' })).toString('base64') }).catch(() => {});
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }, { urlPattern: 'https://*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width, height: phone ? 844 : 800, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
  if (phone) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW}
    // How much of an element's text is out of its own box, or of the screen, in px.
    window.over = (el) => { if (!el) return null; const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(), box = el.getBoundingClientRect();
      return Math.max(0, Math.round(b.right - Math.min(box.right, innerWidth))); };
    window.linesOf = (el) => el ? Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)) : null;` });
  const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"', 30000); };
  const sideways = async (name) => { const [w, c] = await js('[document.documentElement.scrollWidth, document.documentElement.clientWidth]'); t.ok(`${name}: the page does not scroll sideways`, w <= c, `scrollWidth ${w}, clientWidth ${c}`); };
  const shoot = async (name, target) => {
    if (!SHOTS) return;
    for (const theme of ['dark', 'light']) {
      await js(`${theme === 'light' ? "document.documentElement.dataset.theme = 'light';" : 'delete document.documentElement.dataset.theme;'} ${target ? `document.querySelector(${JSON.stringify(target)})?.scrollIntoView({ block: 'center' });` : ''} 1`);
      await wait(250);
      await send('Page.bringToFront');
      writeFileSync(join(SHOTS, `${name}-${theme}-${width}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    }
    await js(`delete document.documentElement.dataset.theme; 1`);
  };

  await go('/llms.txt');
  await js(`(() => { localStorage.clear(); for (const [k, v] of Object.entries(${JSON.stringify(STORE)})) localStorage.setItem(k, v); return 1; })()`);
  errors.length = 0;

  lines.push('\n--- Home: boost cards ---');
  await go('/');
  const card = (id) => `document.querySelector('article[data-note-id="${id}"]')`;
  t.ok('the three notes are there, with their shows and episodes', await until(`${JSON.stringify(Object.values(N))}.every((id) => /Mere[^]*Episode 212|Donau[^]*Die Donau|Die Donau/i.test(document.querySelector('article[data-note-id="' + id + '"]')?.innerText))`, 15000));
  // A name is READABLE when its own box shows some of it: a button that its parent cut has a box but no
  // ink, so the point in the middle of its first letters is asked for.
  const readable = (id, title) => js(`(() => { const a = ${card(id)}; a.scrollIntoView({ block: 'center' }); const b = [...a.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(title)});
    if (!b) return 'no button'; const r = b.getBoundingClientRect(); const p = b.parentElement.closest('.truncate');
    if (p && p.scrollWidth > p.clientWidth + 1) return 'its parent is cut'; return r.width >= 60 && r.right <= innerWidth && r.height >= 24 ? 'yes' : JSON.stringify([r.width, r.height, r.right]); })()`);
  t.equal('the show name can be read, and is a 24px target', await readable(N.ordinary, ORDINARY.title), 'yes');
  t.equal('...and the episode name', await readable(N.ordinary, FEEDS.get(ORDINARY)[0].title), 'yes');
  t.equal('two long names: the show', await readable(N.long, NAMES.title), 'yes');
  t.equal('...and the episode', await readable(N.long, FEEDS.get(NAMES)[0].title), 'yes');
  const stamp = (id) => js(`${card(id)}?.querySelector('.stamp')?.textContent.trim()`);
  t.equal('1 sat is one sat', await stamp(N.ordinary), '⚡ 1 sat');
  t.equal('a large amount has separators', await stamp(N.long), '⚡ 1,234,567 sats');
  t.equal('a client name with no spaces stays in the card', await js(`(() => { const s = [...${card(N.long)}.querySelectorAll('span')].find((x) => x.textContent.startsWith('via ')); return over(s) === 0 && s.getBoundingClientRect().right <= ${card(N.long)}.getBoundingClientRect().right; })()`), true);
  t.equal('the episode title of the large card stays in it, on two lines at most', await js(`(() => { const b = [...${card(N.card)}.querySelectorAll('button')].find((x) => x.title.startsWith('Die ')); const s = b?.querySelector('span') ?? b; return b ? [over(b), linesOf(s) <= 2] : 'no card'; })()`), [0, true]);
  const own = `[...document.querySelectorAll('article')].find((a) => !a.dataset.noteId && a.innerText.includes('Episode 212: A New Way'))`;
  t.equal('MY BOOSTS card: both names, and separators', await js(`(() => { const a = ${own}; if (!a) return 'no card'; const names = [...a.querySelectorAll('span')].filter((s) => !s.children.length && (s.textContent === ${JSON.stringify(NAMES.title)} || s.textContent === 'Episode 212: A New Way'));
    const line = names[0].parentElement.closest('.truncate'); return [names.length, !line || line.scrollWidth <= line.clientWidth + 1, a.querySelector('.stamp').textContent.trim()]; })()`), [2, true, '⚡ 1,234,567 sats']);
  await sideways('home');
  await shoot('home', `article[data-note-id="${N.long}"]`);

  const hint = (sel) => js(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return 'no box'; const c = document.createElement('canvas').getContext('2d'); const s = getComputedStyle(i); c.font = s.font;
    const room = i.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); const need = c.measureText(i.placeholder).width; return need <= room ? 'fits' : Math.round(need) + ' of ' + Math.round(room); })()`);
  t.equal('the search box shows its whole hint', await hint('input[placeholder*="earch"]'), 'fits');
  t.equal('...and a screen reader still hears the long one', await js(`document.querySelector('input[placeholder*="earch"]').getAttribute('aria-label')`), 'search podcasts, music and playlists…');

  await js(`(() => { const i = document.querySelector('input[placeholder*="earch"]'); i.scrollIntoView({ block: 'center' }); const b = i.closest('form, div.flex')?.querySelector('button[aria-haspopup]') ?? document.querySelector('button[aria-haspopup="listbox"], button[aria-haspopup="menu"]'); b?.click(); return 1; })()`);
  const npubMode = `[...document.querySelectorAll('[role="option"], [role="menuitem"], [role="menuitemradio"]')].find((x) => /npub/i.test(x.textContent))`;
  if (await until(`!!${npubMode}`, 3000)) {
    await js(`${npubMode}.click(); 1`);
    await until(`!!document.querySelector('input[placeholder*="npub"]')`, 3000);
    t.equal('...and its hint for a pasted key', await hint('input[placeholder*="npub"]'), 'fits');
  } else t.ok('the selector of the search box opens', false);

  lines.push('\n--- Show page ---');
  await go(`/?podcast=${ORDINARY.podcastGuid}`);
  t.ok('the episodes are listed', await until(`document.querySelectorAll('li [data-row-play]').length === 4`, 20000));
  const row = (k) => js(`(() => { const li = document.querySelectorAll('li [data-row-play]')[${k}].closest('li'); return li.querySelector('.text-xs.text-muted').innerText.replace(/\\s+/g, ' ').trim(); })()`);
  t.ok('no length: no lone 0', !/(^|\s)0(\s|$)/.test(await row(1)), await row(1));
  t.ok('no date: no lone 0, and no dot in front of the length', /^0:59/.test(await row(2)), await row(2));
  t.equal('one payee is one recipient', await js(`[...document.querySelectorAll('button')].map((b) => b.textContent.trim()).find((x) => /recipient/i.test(x) && /⚡/.test(x))?.replace(/\\s*[▾▸▴].*$/, '')`), '⚡ 1 recipient');
  const letter = (k) => js(`document.querySelectorAll('li [data-row-play]')[${k}].querySelector('[data-cover-letter], [aria-hidden="true"]').innerText.trim()`);
  if (phone) t.equal('under the play mark there is no letter', [await letter(0), await js(`getComputedStyle(document.querySelector('[data-row-play-badge]')).display !== 'none'`)], ['', true]);
  else t.equal('with a mouse the letter is there, and an emoji is whole', [await letter(0), await letter(3)], ['E', '👩‍🚀']);
  await sideways('show');
  await shoot('show', 'li [data-row-play]');
  await js(`document.documentElement.style.fontSize = '200%'; scrollTo(0, 0); 1`); await wait(300);
  const h2 = `[...document.querySelectorAll('h2')].find((h) => h.textContent.trim() === ${JSON.stringify(ORDINARY.title)})`;
  t.ok('text at 200%: the show title has room for a word', await js(`${h2}.getBoundingClientRect().width >= innerWidth * (innerWidth < 500 ? 0.5 : 0.1)`), await js(`${h2}?.getBoundingClientRect().width`));
  t.equal('...and the name in the header is whole, inside its bar, and not on SIGN IN', await js(`(() => { const s = document.querySelector('[data-wordmark]') ?? document.querySelector('header a span, header button span'); const r = s.getBoundingClientRect(); const h = s.closest('header'); const b = h.getBoundingClientRect();
    const next = [...h.querySelectorAll('button')].find((x) => /sign in/i.test(x.textContent)).getBoundingClientRect(); const ink = document.createRange(); ink.selectNodeContents(s);
    return [s.scrollWidth <= s.clientWidth + 1, r.top >= b.top && r.bottom <= b.bottom + 1, ink.getBoundingClientRect().right <= next.left]; })()`), [true, true, true]);
  await sideways('show at 200%');
  await shoot('show-200');

  await go(`/?podcast=${EMPTY.podcastGuid}`);
  t.ok('a show with no episodes says so', await until(`/no episodes/i.test(document.body.innerText)`, 15000));
  await shoot('empty');
  await go(`/?podcast=${EMPTY_ALBUM.podcastGuid}`);
  t.ok('...and an album says tracks', await until(`/no tracks/i.test(document.body.innerText)`, 15000));
  await go(`/?podcast=${EMOJI.podcastGuid}`);
  await until(`document.querySelectorAll('li [data-row-play]').length === 1`, 15000);
  t.equal('a show named with an emoji first: its tile is the emoji, not a broken half', await js(`[...document.querySelectorAll('[aria-hidden="true"]')].some((x) => x.textContent.trim() === '🎸') && !document.body.innerText.includes('\\ufffd') && ![...document.querySelectorAll('[aria-hidden="true"]')].some((x) => /^[\\ud800-\\udbff]$/.test(x.textContent.trim()))`), true);

  lines.push('\n--- A long word: show page, player ---');
  await go(`/?podcast=${NAMES.podcastGuid}`);
  await until(`!!document.querySelector('li [data-row-play]')`, 15000);
  await until(`[...document.querySelectorAll('h2, h3')].some((h) => /Boosts/.test(h.textContent))`, 8000);
  t.equal('no heading of the show page runs out of its box', await js(`[...document.querySelectorAll('h2, h3')].filter((h) => over(h) > 0).map((h) => h.textContent.slice(0, 30))`), []);
  await sideways('show with long names');
  await shoot('long-show');
  await js(`document.querySelector('li [data-row-play]').click(); 1`);
  await until(`!!document.querySelector('${MINI_BAR}')`, 10000);
  await wait(300);
  const FULL = `document.querySelector('[data-fullscreen-player]')`;
  await js(`(document.querySelector('${MINI_BAR} [aria-label*="ullscreen"]') ?? document.querySelector('${MINI_BAR}')).click(); 1`);
  t.ok('the full player opens', await until(`!!${FULL}?.querySelector('h1')`, 8000));
  await wait(400);
  t.equal('the title stays in the player, and no pane slides sideways', await js(`(() => { const f = ${FULL}; return [over(f.querySelector('h1')), [f, ...f.querySelectorAll('*')].filter((x) => /auto|scroll/.test(getComputedStyle(x).overflowX) && x.scrollWidth > x.clientWidth + 1 && x.clientWidth > 200).length]; })()`), [0, 0]);
  t.equal('the five transport buttons are on one line', await js(`(() => { const f = ${FULL}; const p = [...f.querySelectorAll('button')].filter((b) => /^(Previous|Next|Back|Forward|Play|Pause|Skip|Start|Restart)/i.test(b.getAttribute('aria-label') ?? '') && b.offsetParent && b.closest('.flex-wrap.justify-center')); return [p.length, new Set(p.map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })).size]; })()`), [5, 1]);
  await shoot('player');

  lines.push('\n--- Library ---');
  await go('/music/saved');
  t.ok('the Library shows', await until(`document.querySelectorAll('[data-saved-section]').length >= 3`, 15000));
  t.equal('no title takes more than two lines', await js(`[...document.querySelectorAll('[data-saved-section] .line-clamp-2')].map(linesOf).filter((n) => n > 2)`), []);
  t.equal('a long artist name stays in its button, and the button on the page', await js(`(() => { const c = document.querySelector('[data-saved-section="artists"] li > a'); const r = c.getBoundingClientRect(); return [c.scrollWidth <= c.clientWidth + 1, r.right <= innerWidth]; })()`), [true, true]);
  await sideways('Library');
  await shoot('library', '[data-saved-section="artists"]');

  await go('/favorites');
  await until(`!!document.querySelector('[aria-label="Filter favorites"]')`, 15000);
  t.equal('the filter box shows its whole hint', await hint('[aria-label="Filter favorites"]'), 'fits');
  await sideways('favorites');
  await shoot('favorites');

  lines.push('\n--- The episode page ---');
  await go(`/?podcast=${NAMES.podcastGuid}&episode=${encodeURIComponent(FEEDS.get(NAMES)[0].guid)}`);
  await until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000); await wait(300);
  t.equal('a long title and a long show stay in their boxes', await js(`[...document.querySelectorAll('h1, h2, h3, main button, main a')].filter((h) => /^(Die )?Donau/.test(h.textContent) && h.getClientRects().length && over(h) > 0).map((h) => h.textContent.slice(0, 30))`), []);
  await sideways('episode'); await shoot('episode');
  await go(`/?podcast=${ORDINARY.podcastGuid}&episode=${encodeURIComponent(FEEDS.get(ORDINARY)[2].guid)}`);
  await until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000); await wait(300);
  t.equal('an episode with no date: no lone 0', await js(`document.querySelector('main').innerText.split(/\\n/).filter((x) => x.trim() === '0')`), []);
  await shoot('episode-nodate');

  lines.push('\n--- The header with a wallet ---');
  // With a wallet the right side is twice as wide. It is an NWC string made here, for a wallet that
  // nobody runs: the relay on this machine gives no answer, so the last known balance stays.
  const bar = () => js(`(() => { const s = document.querySelector('[data-wordmark]'); const h = s.closest('header'); const next = [...h.querySelectorAll('button')].find((x) => /wallet/i.test(x.getAttribute('aria-label') ?? '')).getBoundingClientRect(); const r = s.getBoundingClientRect(); const first = document.createRange(); first.setStart(s.firstChild, 0); first.setEnd(s.firstChild, s.textContent.indexOf(' '));
    return [/21,000/.test(h.innerText), Math.round(h.getBoundingClientRect().height), linesOf(s) <= 2, r.right <= next.left + 1 && first.getBoundingClientRect().right <= r.right + 1]; })()`);
  await js(`localStorage.setItem('bmb:nwc_uri', ${JSON.stringify(NO_WALLET)}); localStorage.setItem('bmb:wallet_balance:guest', JSON.stringify({ rail: 'nwc', balance: 21000, ts: Date.now() })); 1`);
  await go(`/?podcast=${ORDINARY.podcastGuid}`);
  t.ok('a wallet is connected', await until(`/21,000/.test(document.querySelector('header')?.innerText)`, 10000));
  t.equal('beside a balance the header keeps its 71px, and the name its box', await bar(), [true, 71, true, true]);
  await shoot('wallet');
  await js(`document.documentElement.style.fontSize = '200%'; 1`); await wait(300);
  t.equal('...and at 200% the name has room for its first word, and is not on the balance', (await bar()).filter((_, i) => i !== 1), [true, true, true]);
  await shoot('wallet-200');

  lines.push('\n--- The boost window ---');
  // Opened with that wallet, never sent: nobody runs it, and SEND is not pressed.
  const D = `document.querySelector('[role="dialog"]')`;
  const SEND = `[...(${D}?.querySelectorAll('button') ?? [])].find((b) => /^send /i.test(b.textContent.trim()))`;
  const type = async (n) => { await js(`(() => { const e = ${D}.querySelector('input[inputmode="numeric"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '${n}'); e.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await wait(200); };
  const inside = () => js(`(() => { const d = ${D}; return [d.scrollWidth <= d.clientWidth, [...d.querySelectorAll('h3, p, div, button:not([data-modal-close])')].filter((x) => x.getClientRects().length && (x.tagName !== 'DIV' || !x.childElementCount) && !/truncate|sr-only/.test(x.className) && over(x) > 0).map((x) => x.textContent.slice(0, 40))]; })()`);
  await go(`/?podcast=${NAMES.podcastGuid}&episode=${encodeURIComponent(FEEDS.get(NAMES)[0].guid)}`);
  await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 15000); await wait(300);
  await js(`document.querySelector('button[aria-label="Boost this episode"]').click()`);
  t.ok('it opens', await until(`!!${D}?.querySelector('input[inputmode="numeric"]')`, 10000)); await wait(300);
  t.equal('an empty amount: it does not say that nothing goes to the show', await js(`/Nothing goes to/.test(${D}.innerText)`), false);
  t.equal('a long title and a long show stay inside the window', await inside(), [true, []]);
  await shoot('boost-empty');
  await type('1');
  t.ok('1 sat for two hosts: the window says who it does not reach', await js(`/1 sat reaches 1 of 2 in/.test(${D}.innerText)`), await js(`${D}.innerText`));
  await type('1234567');
  t.equal('a large amount has separators on the button', await js(`${SEND}?.textContent.trim()`), 'Send 1,234,567 sats');
  t.ok('...and in the list of who gets it', await js(`/617,284 sats/.test(${D}.innerText) && /617,283 sats/.test(${D}.innerText)`), await js(`${D}.innerText`));
  t.equal('...and still nothing is wider than the window', await inside(), [true, []]);
  await shoot('boost-amount');
  await js(`document.documentElement.style.fontSize = '200%'; 1`); await wait(300);
  t.equal('text at 200%: the button shows the whole amount', await js(`(() => { const d = ${D}.getBoundingClientRect(), b = ${SEND}, r = b.getBoundingClientRect(); return [r.right <= d.right && r.left >= d.left, over(b) <= 0]; })()`), [true, true]);
  // Signed out: one box with the site's address in it, which is one long word.
  const share = await js(`(() => { const d = ${D}, x = [...d.querySelectorAll('label')].find((l) => /share boost on nostr/i.test(l.textContent)); if (!x) return null; const r = x.getBoundingClientRect(), o = d.getBoundingClientRect(); return [x.scrollWidth <= x.clientWidth, r.left >= o.left && r.right <= o.right, d.scrollWidth <= d.clientWidth]; })()`);
  t.equal('...and "Share boost on Nostr" stays in its box, and the box in the window', share, [true, true, true]);
  await shoot('boost-200');

  lines.push('\n--- BOOST ALL ---');
  await go(`/?podcast=${SONGS.podcastGuid}&episode=${encodeURIComponent(FEEDS.get(SONGS)[0].guid)}`);
  await until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 15000); await wait(400);
  await js(`document.querySelector('button[aria-label="Boost this episode"]').click()`);
  await until(`!!${D}?.querySelector('input[inputmode="numeric"]')`, 10000); await wait(300);
  await type('1');
  t.ok('BOOST, 1 sat for two hosts: it says who gets nothing', await js(`/Nothing goes to|reaches 1 of/.test(${D}.innerText)`), await js(`${D}.innerText`));
  t.equal('...and a show name of one word stays inside the window', await inside(), [true, []]);
  await go(`/?podcast=${SONGS.podcastGuid}&episode=${encodeURIComponent(FEEDS.get(SONGS)[0].guid)}`);
  const ITEM = `[...document.querySelectorAll('[role="menuitem"]')].find((b) => /boost all 3 tracks/i.test(b.textContent))`;
  await until(`!!document.querySelector('button[aria-label="More actions"]')`, 15000); await wait(400);
  await js(`document.querySelector('button[aria-label="More actions"]').click()`);
  await until(`!!${ITEM}`, 10000);
  await js(`${ITEM}?.click()`);
  t.ok('BOOST ALL opens with its three tracks', await until(`/Boost 3 tracks/i.test(${D}?.innerText ?? '')`, 10000), await js(`${D}?.innerText`)); await wait(300);
  await type('100000');
  t.ok('BOOST ALL: the total has separators', await js(`/3 × 100,000 = 300,000 sats/.test(${D}.innerText)`), await js(`${D}.innerText`));
  t.equal('BOOST ALL: long words stay inside the window', await inside(), [true, []]);
  await shoot('boostall');
  await js(`${D}.scrollTop = 0; ${D}.querySelector('ul')?.scrollIntoView({ block: 'center' }); 1`);
  await shoot('boostall-tracks');

  t.equal('no page error', errors, []);
  console.log(lines.join('\n'));
  return [t.count, t.fails];
}

// Pictures one width at a time: a page that is not in front gives none.
const results = [];
if (SHOTS) for (const w of WIDTHS) results.push(await run(w));
else results.push(...await Promise.all(WIDTHS.map(run)));
const [count, fails] = [0, 1].map((i) => results.reduce((n, r) => n + r[i], 0));
console.log(`\n${count - fails}/${count} passed`);
await exit(fails ? 1 : 0);

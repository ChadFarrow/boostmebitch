// e2e for the CARD of a clip note under an episode (docs/ui.md, "Clips on Nostr"): a kind 1 with
// a `clip` tag, from this app or from another one (the Hopp app's format). The sending half is
// `npm run e2e:clipnostr`; the parser's own pins are `npm run check:clipevent`.
//
//   npm run e2e -- only clipcard        # both runs: the switch on, and `--off` on the plain build
//
// The show is invented (scripts/fixed-feeds.mjs), the relay is in this process, the keys are
// thrown away, and nobody signs in, so nothing can be published.
//
// WHAT IT PINS:
//   1. A clip note is a card with its title, times and ▶; its title and times are not in the text
//      a second time; it stays a comment and is no boost.
//   2. SEVEN accounts with a link to one host all show: the spam rule hides none.
//   3. A note of the Hopp app is the same card.
//   4. ▶ plays from the start of the stretch and stops at its end.
//   5. A range past the end of the file stops with the file: Up Next does NOT start. A start past
//      the end does not play, and says so.
//   6. Hostile notes are ordinary comments: two `clip` tags, `1e2`, a length of 0, no show. A title
//      with a link in it is no title, and a boost with a `clip` tag is a boost.
//      A real clip of Hopp (scripts/fixtures/hopp-clip-note.json) on a long invented episode: title,
//      times, words, its page by host, and ▶ for exactly 23:25.6 to 26:14.4. A real airdrop reply under
//      it is treated as under any note.
//      A note is found by its item GUID alone, which any feed can copy: one that names ANOTHER show has
//      no ▶ here, and neither has a reply with a clip of another show.
//   7. 390 and 320 wide: no sideways scroll, ▶ is 44 x 44.
//   8. `--off` (beta and www): every note is a comment with its text and its link, and nothing breaks.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { createRelay } from './local-relay.mjs';
import { LONG_SHOW, TALK_A, TALK_B, fixedMedia } from './fixed-feeds.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const OFF = process.argv.includes('--off');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clipcard\`.`);

const EP = TALK_A.items[0]; // 1200 s
const FEED = TALK_A.guid;
const now = Math.floor(Date.now() / 1000);
const relay = createRelay({ port: 0, log: null });
const RELAY = `ws://127.0.0.1:${await relay.ready}`;

const SHOW_TAGS = [['i', `podcast:guid:${FEED}`], ['k', 'podcast:guid']];
const ITEM_TAGS = [['i', `podcast:item:guid:${EP.guid}`], ['k', 'podcast:item:guid']];
let n = 0;
const put = (content, tags) => {
  const e = finalizeEvent({ kind: 1, created_at: now - 60 * ++n, content, tags }, generateSecretKey());
  relay.events.set(e.id, e);
  return e.id;
};
/** A note as this app sends it, from an account of its own; `file`: with the clip as a video in it. */
const FILE = `https://blossom.example/${'c'.repeat(64)}.mp4`;
const ours = (title, start, length, range, i, file) => {
  const sk = generateSecretKey(); const id = `clipcard${i}`;
  const url = `https://alpha.boostmebitch.com/clip/${id}`;
  const e = finalizeEvent({ kind: 1, created_at: now - 60 * ++n, content: `${title}\n\nClip from ${TALK_A.title}: ${EP.title}\n${range}\n${url}${file ? `\n\n${file}` : ''}`,
    tags: [...SHOW_TAGS, ...ITEM_TAGS, ['clip', start, length], ['q', `35333:${getPublicKey(sk)}:${id}`], ['k', '35333'], ['r', url], ...(file ? [['imeta', `url ${file}`, 'm video/mp4', `x ${'c'.repeat(64)}`]] : []), ['client', 'BoostMeBitch']] }, sk);
  relay.events.set(e.id, e);
  return e.id;
};
const OURS = Array.from({ length: 7 }, (_, i) => ours(`Invented clip ${i}`, String(100 + i), '30', `1:4${i} to 2:1${i}`, i, i === 1 ? FILE : ''));
const HOPP = put('A clip from Hopp\n\nWhat they said there\n\nhttps://hopp.example/x', [...ITEM_TAGS, ...SHOW_TAGS, ['clip', '10.5', '20.125']]);
// Hopp's own example (docs/clip-format.md), on the invented episode and with its times inside it.
const HOPP_PAGE = put('Warum Lightning hier passt\n\n"Ein Zahlungskanal ist wie ein Deckel in der Kneipe."\n\nhttps://open.sovereigncast.space/open?feed=https%3A%2F%2Ffeeds.example.org%2Fshow.xml&episode=ep-307&t=723&d=45', [...ITEM_TAGS, ...SHOW_TAGS, ['clip', '723', '45']]);
const SHORT = ours('A second and a half', '20', '1.5', '0:20 to 0:21', 9);
const PAST_END = put('It runs past the end', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '1190', '60']]);
const PAST_START = put('It starts past the end', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '5000', '60']]);
const LINK_TITLE = put('Look at https://evil.example/win now\n\nmore text', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '50', '10']]);
const BIDI = put('\u202eTurned title\nand its text', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '60', '10']]);
const PLAIN = {
  'two clip tags': put('Two tags here', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '1', '10'], ['clip', '1', '10']]),
  'a length of 1e2': put('Exponent here', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '1', '1e2']]),
  'a length of 0': put('Zero here', [...SHOW_TAGS, ...ITEM_TAGS, ['clip', '1', '0']]),
  'no show': put('No show here', [...ITEM_TAGS, ['clip', '1', '10']]),
  'no clip tag': put('Only words here', [...SHOW_TAGS, ...ITEM_TAGS]),
};
const BOOST = put('A boost with a clip tag', [...SHOW_TAGS, ...ITEM_TAGS, ['t', 'boostagram'], ['amount', '21000'], ['clip', '1', '10']]);
// The real events with other `i` and `e` values, so signed again: the episode is an invented one of 9600 s.
const REAL = JSON.parse(readFileSync(new URL('./fixtures/hopp-clip-note.json', import.meta.url), 'utf8'));
const LONG = LONG_SHOW.items[0];
const LONG_TAGS = [['i', `podcast:item:guid:${LONG.guid}`], ['k', 'podcast:item:guid'], ['i', `podcast:guid:${LONG_SHOW.guid}`], ['k', 'podcast:guid']];
const REAL_CLIP = put(REAL.clip.content, [...LONG_TAGS, ...REAL.clip.tags.filter((x) => x[0] === 'clip' || x[0] === 'client')]);
const WORDS = put('An ordinary comment', LONG_TAGS);
const answer = (root, content) => put(content, REAL.reply.tags.filter((x) => x[0] !== 'p').map((x) => (x[0] === 'e' ? ['e', root, '', 'root'] : x)));
const ONE_BOT = [REAL_CLIP, WORDS].map((id) => answer(id, REAL.reply.content));
const WAVE = [REAL_CLIP, WORDS, REAL_CLIP, WORDS].map((id) => answer(id, REAL.reply.content.replace('happy.evmorbit.cc', 'wave.example')));
const OTHER_SHOW = [['i', `podcast:guid:${TALK_B.guid}`], ['k', 'podcast:guid']];
PLAIN['another show with this item GUID'] = put('Not of this show here', [...OTHER_SHOW, ...ITEM_TAGS, ['clip', '1', '10']]);
PLAIN['a reply with a clip of another show'] = put('Reply to that here', [['e', OURS[0], '', 'root'], ...OTHER_SHOW, ['i', `podcast:item:guid:${TALK_B.items[0].guid}`], ['k', 'podcast:item:guid'], ['clip', '1', '10']]);
const REPLY = put('A reply with a clip of this show', [['e', OURS[0], '', 'root'], ...SHOW_TAGS, ...ITEM_TAGS, ['clip', '70', '10']]);
const ALL = [REPLY, ...OURS, HOPP, HOPP_PAGE, SHORT, PAST_END, PAST_START, LINK_TITLE, BIDI, ...Object.values(PLAIN), BOOST];

const media = await fixedMedia();
const { page } = await launchChrome({ name: 'clipcard', autoplay: true, clock: true, outsideRelay: RELAY, args: media.args });
const { send, js, until } = page;
const t = checker();
const exceptions = [];
page.on((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)); });
await send('Page.enable'); await send('Runtime.enable');
const PHONE = { width: 390, height: 844, deviceScaleFactor: 3, mobile: true };
await send('Emulation.setDeviceMetricsOverride', PHONE);

const note = (id) => `document.querySelector('[data-note-id="${id}"]')`;
const card = (id) => `${note(id)}?.querySelector('[data-clip-note-card]')`;
const textOf = (id) => js(`${note(id)}?.innerText ?? ''`);
const play = (id) => js(`(${card(id)}.querySelector('[data-clip-note-play]').click(), 1)`);
const audio = () => js(`(() => { const a = document.querySelector('audio'); return a ? { t: a.currentTime, paused: a.paused, src: a.currentSrc } : null; })()`);
const shot = async (id, file) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, m] of [['phone', PHONE], ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }], ['phone-light', PHONE]]) {
    await send('Emulation.setDeviceMetricsOverride', m);
    await js(`document.documentElement.dataset.theme = '${w.endsWith('light') ? 'light' : 'dark'}'`);
    await js(`(${note(id)}.scrollIntoView({ block: 'center' }), 1)`);
    await wait(400);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${SHOTS}/${file}-${w}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
  }
  await js(`document.documentElement.dataset.theme = 'dark'`);
  await send('Emulation.setDeviceMetricsOverride', PHONE);
};

await send('Page.navigate', { url: `${APP}/?podcast=${FEED}&episode=${encodeURIComponent(EP.guid)}` });
const TAB = `[...document.querySelectorAll('[role=tab]')].find((b) => /^(boosts|comments)/i.test(b.textContent.trim()))`;
t.ok('the invented episode opens', await until(`!!${TAB}`, 30000));
await js(`(${TAB}.click(), 1)`);
t.ok('its notes are there', await page.skipUntil(`!!${note(OURS[0])}`, 30000));
await page.skip(12_000); // the read ends, and the quoted events are in
await wait(400);
const shown = await js(`[...document.querySelectorAll('[data-note-id]')].map((e) => e.dataset.noteId)`);
t.equal('2. every note shows, seven accounts with one link host too', ALL.filter((id) => !shown.includes(id)), []);
t.equal('...and nothing is hidden as spam', await js(`/likely spam/i.test(document.body.innerText)`), false);

if (OFF) {
  t.equal('off: no card', await js(`document.querySelectorAll('[data-clip-note-card]').length`), 0);
  const text = await textOf(OURS[0]);
  t.ok('off: the note is a comment with its title, times and link', /Invented clip 0/.test(text) && /1:40 to 2:10/.test(text) && /alpha\.boostmebitch\.com\/clip\/clipcard0/.test(text) && /comment/i.test(text), text);
  await shot(OURS[0], 'clip-note-switch-off');
} else {
  const title = (id) => js(`${card(id)}?.querySelector('[data-clip-note-title]')?.textContent ?? null`);
  const range = (id) => js(`${card(id)}?.querySelector('[data-clip-note-range]')?.textContent ?? null`);
  t.equal('1. our note is a card: title and times', [await title(OURS[0]), await range(OURS[0])], ['Invented clip 0', '1:40 to 2:10 · 0:30']);
  const text = await textOf(OURS[0]);
  t.equal('...each of them once', [text.match(/Invented clip 0/g)?.length, text.match(/1:40 to 2:10/g)?.length], [1, 1]);
  t.ok('...with its link, as a comment and not a boost', /alpha\.boostmebitch\.com →/.test(text) && await js(`${card(OURS[0])}.querySelector('a').href`) === 'https://alpha.boostmebitch.com/clip/clipcard0' && /💬 comment/i.test(text) && !/⚡ (boost|\d)/i.test(text), text);
  const withFile = await textOf(OURS[1]);
  t.equal('...with a video in the note: the same card and link, and no raw address of the file', [await title(OURS[1]), await js(`${card(OURS[1])}.querySelector('a').href`), /\.mp4|blossom/.test(withFile)], ['Invented clip 1', 'https://alpha.boostmebitch.com/clip/clipcard1', false]);
  t.equal('3. a Hopp note is the same card', [await title(HOPP), await range(HOPP)], ['A clip from Hopp', '0:10 to 0:30 · 0:20']);
  t.equal('...and so is the example of their page', [await title(HOPP_PAGE), await range(HOPP_PAGE), /Deckel in der Kneipe/.test(await textOf(HOPP_PAGE))], ['Warum Lightning hier passt', '12:03 to 12:48 · 0:45', true]);
  t.equal('a clip under 3 s is a card too', await title(SHORT), 'A second and a half');
  for (const [why, id] of Object.entries(PLAIN)) t.equal(`6. no card: ${why}`, [await js(`!!${card(id)}`), / here/.test(await textOf(id))], [false, true]);
  t.equal('...but a reply with a clip of THIS show is a card', await title(REPLY), 'A reply with a clip of this show');
  t.equal('...a boost with a clip tag is a boost', [await js(`!!${card(BOOST)}`), /⚡ 21/.test(await textOf(BOOST))], [false, true]);
  t.equal('...a title with a link is no title, and the link stays in the text', [await title(LINK_TITLE), /evil\.example\/win/.test(await textOf(LINK_TITLE)), await js(`!!${card(LINK_TITLE)}.querySelector('a')`)], ['Clip', true, false]);
  t.equal('...marks that turn text go from a title', await title(BIDI), 'Turned title');
  await shot(OURS[0], 'clip-note-card');
  await shot(OURS[1], 'clip-note-video');
  await shot(HOPP, 'clip-note-hopp');

  for (const width of [390, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { ...PHONE, width });
    await wait(300);
    t.equal(`7. ${width} wide: no sideways scroll, every ▶ at least 44 x 44`, await js(`(() => ({ over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll('[data-clip-note-play]')].map((b) => b.getBoundingClientRect()).filter((r) => r.width < 43.5 || r.height < 43.5).length }))()`), { over: 0, small: 0 });
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);

  t.equal('the ▶ has a name with the title', await js(`${card(HOPP)}.querySelector('button').getAttribute('aria-label')`), 'Play clip A clip from Hopp');
  await play(HOPP);
  t.ok('4. ▶ plays from the start of the stretch', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 10.4 && a.currentTime < 16; })()`, 20000), JSON.stringify(await audio()));
  t.equal('...and the button says that it plays', await js(`${card(HOPP)}.querySelector('button').getAttribute('aria-pressed')`), 'true');
  await js(`(document.querySelector('audio').currentTime = 29.6, 1)`);
  t.ok('...and stops at its end', await until(`document.querySelector('audio').paused`, 10000) && Math.abs((await audio()).t - 30.625) < 0.6, JSON.stringify(await audio()));

  await play(PAST_START);
  t.ok('5. a start past the end does not play, and says so', await until(`/starts after the end of the episode/.test(${card(PAST_START)}.innerText)`, 10000) && (await audio()).paused);
  await shot(PAST_START, 'clip-note-past-the-end');
  // The same with nothing loaded: the start seek of a new source goes near the end, not on it.
  await js(`(localStorage.clear(), 1)`);
  await send('Page.reload');
  await until(`!!${TAB}`, 30000);
  await js(`(${TAB}.click(), 1)`);
  await page.skipUntil(`!!${card(PAST_START)}`, 30000);
  t.ok('...nothing is loaded after a reload', !(await audio())?.src, JSON.stringify(await audio()));
  await play(PAST_START);
  t.ok('...and it says so there too', await until(`/starts after the end of the episode/.test(${card(PAST_START)}.innerText)`, 15000) && (await audio()).paused, JSON.stringify(await audio()));

  // The real clip, on the long episode.
  await send('Page.navigate', { url: `${APP}/?podcast=${LONG_SHOW.guid}&episode=${encodeURIComponent(LONG.guid)}` });
  await until(`!!${TAB}`, 30000);
  await js(`(${TAB}.click(), 1)`);
  t.ok('a real clip of Hopp is a card', await page.skipUntil(`!!${card(REAL_CLIP)}`, 30000));
  await page.skip(12_000);
  await wait(400);
  const real = await textOf(REAL_CLIP);
  t.equal('...with its title and times', [await title(REAL_CLIP), await range(REAL_CLIP)], ['clips are coming to BMB', '23:25 to 26:14 · 2:48']);
  t.ok('...its words, and its page by name and not as a long address', /version because I'm still trying/.test(real) && /open\.sovereigncast\.space →/.test(real) && !/feed=https/.test(real), real);
  const seen = (ids) => Promise.all(ids.map((id) => js(`!!${note(id)}`)));
  t.equal('...a bot\'s one reply is treated as under any note', new Set(await seen(ONE_BOT)).size, 1);
  t.equal('...and a wave of four accounts is hidden under both', await seen(WAVE), [false, false, false, false]);
  for (const width of [390, 320]) {
    await send('Emulation.setDeviceMetricsOverride', { ...PHONE, width });
    t.ok(`...${width} wide: no sideways scroll, the link at least 44 high`, await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth && ${card(REAL_CLIP)}.querySelector('a').getBoundingClientRect().height >= 44`));
  }
  await send('Emulation.setDeviceMetricsOverride', PHONE);
  await shot(REAL_CLIP, 'clip-note-real-hopp');
  await play(REAL_CLIP);
  t.ok('...▶ starts at 23:25.6', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 1405.5 && a.currentTime < 1412; })()`, 20000), JSON.stringify(await audio()));
  await js(`(document.querySelector('audio').currentTime = 1573, 1)`);
  t.ok('...and stops at 26:14.4', await until(`document.querySelector('audio').paused`, 10000) && Math.abs((await audio()).t - 1574.4) < 0.6, JSON.stringify(await audio()));

  // The clip's own episode is in Up Next, with an episode of another show behind it: the end of an
  // episode that is IN the queue is what started the next one.
  const next = TALK_B.items[0];
  const inQueue = () => js(`JSON.parse(localStorage.getItem('bmb:listen_queue:guest') || '[]').map((q) => q.episode.guid)`);
  const add = `[...document.querySelectorAll('button[aria-label$=" to the queue"]')][0]`;
  const menu = `document.querySelector('button[aria-label="More actions"]')`; // QUEUE is a tile in it
  for (const [show, ep] of [[TALK_A, EP], [TALK_B, next]]) {
    await send('Page.navigate', { url: `${APP}/?podcast=${show.guid}&episode=${encodeURIComponent(ep.guid)}` });
    t.ok(`${ep.title} goes in Up Next`, await until(`document.querySelector('h2')?.textContent.trim() === ${JSON.stringify(ep.title)} && !!${menu}`, 30000) && await js(`(${menu}.click(), 1)`) === 1 && await until(`!!${add}`, 5000) && await js(`(${add}.click(), 1)`) === 1
      && await until(`!!document.querySelector('button[aria-label$=" from the queue"]')`, 5000));
  }
  t.equal('both are there, in order', await inQueue(), [EP.guid, next.guid]);
  await send('Page.navigate', { url: `${APP}/?podcast=${FEED}&episode=${encodeURIComponent(EP.guid)}` });
  await until(`!!${TAB}`, 30000);
  await js(`(${TAB}.click(), 1)`);
  await page.skipUntil(`!!${card(PAST_END)}`, 30000);
  await play(PAST_END);
  t.ok('a range past the end plays its start', await until(`(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime >= 1189.5; })()`, 20000), JSON.stringify(await audio()));
  const src = (await audio()).src;
  await js(`(document.querySelector('audio').currentTime = 1198.5, 1)`);
  t.ok('...and stops with the file', await until(`document.querySelector('audio').paused && document.querySelector('audio').currentTime > 1199`, 15000), JSON.stringify(await audio()));
  await wait(1500);
  t.equal('...Up Next does not start', [(await audio()).src, (await audio()).paused], [src, true]);
  t.equal('...and both are still in it', await inQueue(), [EP.guid, next.guid]);
  t.equal('...and the button is ▶ again', await js(`${card(PAST_END)}.querySelector('button').textContent.trim()`), '▶');
}

t.equal('no page exception', exceptions, []);
relay.kill();
media.close();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

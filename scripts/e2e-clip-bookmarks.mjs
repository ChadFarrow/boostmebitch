// BOOKMARKS FOR A CLIP in a real browser (docs/ui.md, "Bookmarks for a clip").
//
//   npm run e2e -- only clipbookmarks   # Chrome, then the short way in WebKit; `--off` on the plain build
//
// ASKED FOR (Chad, 2026-12-29): "if you hear something that you might want to clip later, you just
// hit a button in the app and then come back and make the clip when you have time". And the place
// of the button, of three that he saw: at the top.
//
// The shows are invented (scripts/fixed-feeds.mjs) and nobody signs in but for the look of the bar.
// The one clip that is saved goes to a LOCAL Postgres, and the script deletes it.
//
// WHAT IT PINS, at 390 x 844 (mobile: true):
//   1. The button stands left of ⋯, on one line with the bar, at 320, 390, 414, landscape and
//      desktop, signed out and signed in with a big balance. Its 44 px target and that of ⋯ are apart.
//      Nothing in the player moves for it. Music has none.
//   2. ONE TAP WITH NO NETWORK: the sound goes on, nothing opens, the line and the screen reader say
//      the time, UNDO takes it back, a double tap is one bookmark, and the line goes by itself.
//      A tap before the next episode's file has said its length keeps no other length.
//   3. It is there after a reload, and LIST lands on it.
//   4. MAKE A CLIP: END at the bookmark, START 60 s before. Nothing plays. Closed: no question, the
//      bookmark is still there, and the player, the kept places, Up Next and what a reload opens are as before.
//   5. SAVE takes the bookmark away, and only that. The clip is in My clips.
//   6. Made on Video: the maker has the picture.
//   7. Remove with UNDO; an episode that is gone, that cannot be read, that only the feed has, whose file
//      changed, and whose file does not load.
//   8. A full list, and a device that cannot keep it, say so.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { ALBUM, LONG_SHOW, SMALL_COVER, TALK_A, TALK_B, VIDEO_SHOW, fixedMedia, itemOf } from './fixed-feeds.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { madeOnce } from './made-once.mjs';
import { launchWebKit, webkitHere } from './webkit.mjs';

const APP = localAppUrl('http://localhost:3123');
const OFF = process.argv.includes('--off');
const SHOTS = process.env.SHOTS_DIR;
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only clipbookmarks\`.`);

const TALK = itemOf(LONG_SHOW, 'An Evening With Captions');
const OTHER = TALK_A.items[0];
const QUEUED = TALK_B.items[0];
const EXTRA = itemOf(VIDEO_SHOW, 'Sound First');
const KEY = 'bmb:clip_bookmarks';
const episodeUrl = (S, it) => `${APP}/?podcast=${S.guid}&episode=${encodeURIComponent(it.guid)}`;
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
const SOUND = `[...document.querySelectorAll('video, audio')].find((e) => e.currentSrc && e.hasAttribute('src'))`;
const PLAYS = `(() => { const e = ${SOUND}; return !!e && !e.paused; })()`;
const MARKS = `(JSON.parse(localStorage.getItem('${KEY}') ?? '{"marks":[]}').marks)`;
const TIMES = `['start', 'end'].map((b) => document.querySelector('[data-clip-value=' + b + ']')?.value)`;
const LINE = `(${q('[data-bookmark-line] > span')}?.innerText ?? '')`;

const t = checker();
/** `ONLY=1,4` runs those parts. Part 2 has the sections 2 and 3, part 4 has 4 and 5. */
const ONLY = process.env.ONLY?.split(',').map(Number);
const runs = (n) => !ONLY || ONLY.includes(n);
const section = (s) => console.log(`\n${s}`);
const files = OFF ? {} : await madeOnce('clipbookmarks', (dir) => {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=240', '-f', 'lavfi', '-i', 'sine=frequency=550:duration=240',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '20', '-c:a', 'aac', '-b:a', '48k', '-shortest', '-movflags', '+faststart', join(dir, 'extra.mp4')]);
});
const media = await fixedMedia({ files });
const { page } = await launchChrome({ name: 'clipbookmarks', autoplay: true, clock: true, args: ['--disable-gpu', ...media.args] });
const { send, js, until } = page;
const exceptions = [];
page.on((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)); });
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 1000 });
await size(390, 844);
const online = (on) => send('Network.emulateNetworkConditions', { offline: !on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await wait(500);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result?.data ?? r.data, 'base64'));
};
/** One look on the phone and the desktop, dark and light, as the review gate wants it. */
const shotAll = async (name) => {
  if (!SHOTS) return;
  await shot(`${name}-phone`);
  const theme = (v) => js(`(() => { const d = document.documentElement.dataset; ${v === 'light' ? `d.theme = 'light'` : 'delete d.theme'}; return 1; })()`);
  await theme('light'); await shot(`${name}-phone-light`); await theme('dark');
  await size(1280, 800); await shot(`${name}-desktop`); await size(390, 844);
  await wait(300);
};
const click = (sel) => js(`(() => { const e = ${q(sel)}; if (!e) return false; e.click(); return true; })()`);
const go = async (url) => { await send('Page.navigate', { url }); };
let visits = 0;
/** A new visit: from a page with no player, which writes its place again when it goes. */
const fresh = async (storage = {}) => {
  await go(`${APP}/llms.txt?${++visits}`);
  await until(`location.search === '?${visits}' && document.readyState === 'complete'`, 20000);
  await js(`(() => { localStorage.clear(); ${SEEN_WHATS_NEW} for (const [k, v] of Object.entries(${JSON.stringify(storage)})) localStorage.setItem(k, v); return 1; })()`);
};
/** Plays an episode from its page, at `at` seconds. */
async function playEpisode(S, it, at) {
  await go(episodeUrl(S, it));
  if (!(await until(`!!(${PLAY})`, 30000))) return false;
  await js(`(${PLAY}).click()`);
  if (!(await until(PLAYS, 30000))) return false;
  if (at) { await js(`(${SOUND}).currentTime = ${at}, 1`); await until(`(${SOUND}).currentTime >= ${at} && (${SOUND}).readyState > 2`, 15000); }
  return true;
}
const openPlayer = async () => { await js(`${q(MINI_BAR)}.click()`); return until(`!!${q('[data-bookmark], button[aria-label="More actions for this episode"]')}`, 15000); };
/** A finger or a key gives the button the focus; `click()` does not. */
const make = async () => { if (!(await until(`!!${q('[data-clip-bookmark-make]')}`, 10000))) return false; await js(`${q('[data-clip-bookmark-make]')}.focus()`); await click('[data-clip-bookmark-make]'); return until(`!!${q('[data-clip-sheet]')}`, 20000); };
const toMyClips = async () => { await go(`${APP}/podcasts/clips`); return until(`!!${q('[data-clip-bookmarks]')}`, 30000); };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** The controls of the top bar, with their 44 px targets. */
const BAR = `(() => {
  const bar = ${q('button[aria-label="Close fullscreen player"]')}.parentElement.parentElement;
  const all = [...bar.querySelectorAll('button, a')].filter((b) => b.offsetParent && !b.closest('[data-bookmark-line]')).map((b) => {
    const r = b.getBoundingClientRect(); const pad = b.classList.contains('hit-44') ? 1 : 0;
    const w = pad ? Math.max(44, r.width) : r.width, h = pad ? Math.max(44, r.height) : r.height, x = r.left + r.width / 2, y = r.top + r.height / 2;
    return { name: b.getAttribute('aria-label') ?? b.innerText.trim(), left: r.left, right: r.right, y, h: r.height, w, hitH: h, hitLeft: x - w / 2, hitRight: x + w / 2 };
  });
  return { all, height: bar.getBoundingClientRect().height, wide: document.documentElement.scrollWidth > document.documentElement.clientWidth };
})()`;
async function barIsGood(what) {
  const { all, height, wide } = await js(BAR);
  const i = all.findIndex((b) => /^Bookmark this moment/.test(b.name));
  const [mark, more] = [all[i], all[i + 1]];
  t.ok(`${what}: the bookmark button is left of ⋯`, i > 0 && /^More actions/.test(more?.name ?? ''), JSON.stringify(all.map((b) => b.name)));
  t.ok('...one line, nothing over another and nothing off the screen', all.every((b, n) => Math.abs(b.y - all[0].y) < 3 && (!n || b.left >= all[n - 1].right)) && all.at(-1).right <= await js('innerWidth') && !wide && height < 72, JSON.stringify({ height, wide, all: all.map((b) => [b.name, b.left, b.right, b.y]) }));
  t.ok('...the same shape as ⋯, and the two targets of 44 px are apart', Math.abs(mark.h - more.h) < 1 && mark.w >= 44 && mark.hitH >= 44 && mark.hitRight <= more.hitLeft + 0.6 && mark.hitLeft >= all[i - 1].hitRight, JSON.stringify([mark, more]));
  return all;
}

if (OFF) {
  section('The plain build (beta and www)');
  await fresh();
  t.ok('an episode plays', await playEpisode(LONG_SHOW, TALK) && await openPlayer());
  t.ok('no bookmark button', await js(`!${q('[data-bookmark]')}`));
  t.equal('nothing threw', exceptions, []);
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  media.close();
  await exit(t.fails ? 1 : 0);
}

const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); await exit(2); }
const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
const made = [];
const mark = { id: 'made-by-the-test', at: Date.now(), t: 200, feedGuid: LONG_SHOW.guid, itemGuid: TALK.guid, enclosureUrl: TALK.enclosure, durationSec: 3600, episodeTitle: TALK.title, showTitle: LONG_SHOW.title, image: SMALL_COVER };
/** A row of Up Next, as the app writes it. */
const queued = (S, it) => ({ episode: { id: it.id, guid: it.guid, title: it.title, enclosureUrl: it.enclosure, enclosureType: 'audio/wav', feedId: S.id, podcastGuid: S.guid }, podcast: { id: S.id, title: S.title, podcastGuid: S.guid } });
const seed = (marks) => ({ [KEY]: JSON.stringify({ marks, gone: [] }) });

/** SAVE as a guest. `d` drives a browser: js, until, type. The id of the new clip. */
async function saveClip(d, title) {
  await d.js(`(() => { const i = ${q('[data-clip-title]')}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(title)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await d.until(`${q('[data-clip-title]')}.value === ${JSON.stringify(title)}`, 3000);
  await wait(200);
  await d.js(`${q('[data-clip-save]')}.click(), 1`);
  await d.until(`!!${q('[data-start-guest], [data-clip-saved]')}`, 20000);
  await d.js(`${q('[data-start-guest]')}?.click(), 1`);
  await d.until(`!!${q('[data-clip-saved]')}`, 20000);
  const id = (await d.js(`${q('[data-clip-url]')}?.innerText ?? ''`)).split('/clip/')[1]?.trim();
  if (id) made.push(id);
  return id;
}

try {
  if (runs(1)) {
    section('1. The button in the top bar');
    await fresh();
    t.ok('music has no bookmark button', await playEpisode(ALBUM, ALBUM.items[0]) && await openPlayer() && await js(`!${q('[data-bookmark]')}`));
    await fresh();
    t.ok('an episode plays', await playEpisode(LONG_SHOW, TALK, 200) && await openPlayer() && await until(`!!${q('[data-bookmark]')}`, 5000));
    for (const [w, h] of [[390, 844], [414, 896], [320, 568], [844, 390], [1280, 800]]) {
      await size(w, h);
      await wait(600);
      await barIsGood(`${w} x ${h}, signed out`);
      await shot(`player-${w}x${h}`);
    }
    await size(390, 844);
    await wait(600);
  }
  if (runs(2)) {
    section('2. One tap, with no network');
    await fresh({ 'bmb:listen_queue:guest': JSON.stringify([queued(LONG_SHOW, TALK), queued(TALK_B, QUEUED)]) });
    await playEpisode(LONG_SHOW, TALK, 200);
    await openPlayer();
    t.ok('(the player is open)', await until(`!!${q('[data-bookmark]')}`, 10000));
    await wait(800);
    const places = `['[aria-label="Close fullscreen player"]', '[data-bookmark]', 'button[aria-label="Pause"].w-14', 'h1'].map((s) => { const e = [...document.querySelectorAll(s)].find((x) => x.offsetParent); const r = e?.getBoundingClientRect(); return r && [r.left, r.top, r.width].map(Math.round); })`;
    const before = await js(places);
    await online(false);
    const from = await js(`(${SOUND}).currentTime`);
    await click('[data-bookmark]');
    t.ok('the line says the time', await until(`/^Bookmarked at 3:2\\d$/.test(${LINE})`, 3000), await js(LINE));
    const first = await js(`${MARKS}[0]`);
    t.ok('...and a screen reader hears the same', await js(`${q('[data-bookmark-said]')}.getAttribute('role') === 'status' && ${q('[data-bookmark-said]')}.innerText === ${LINE}`));
    t.equal('...the button shows that it worked', await js(`${q('[data-bookmark]')}.dataset.bookmark`), 'done');
    await shot('player-tapped');
    await size(320, 568); await wait(400);
    await barIsGood('320 x 568, after the tap');
    t.ok('...the line fits on the screen, with targets of 44 px', await js(`(() => { const r = ${q('[data-bookmark-line]')}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && [...document.querySelectorAll('[data-bookmark-line] button')].every((b) => b.offsetWidth >= 44 && b.offsetHeight >= 44); })()`));
    await shot('player-tapped-320');
    await size(390, 844); await wait(400);
    await wait(800);
    t.ok('...the sound goes on', await js(`${PLAYS} && (${SOUND}).currentTime > ${from + 0.5}`), await js(`(${SOUND}).currentTime`));
    t.ok('...nothing opened, and nothing moved', await js(`!${q('[role=dialog] [role=dialog], [data-clip-sheet], [role=menu]')}`) && JSON.stringify(await js(places)) === JSON.stringify(before), JSON.stringify([before, await js(places)]));
    t.ok('...UNDO and LIST come right after the button, before ⋯', await js(`(() => { const all = [...document.querySelectorAll('[data-fullscreen-player] button')].filter((b) => b.offsetParent); const i = all.indexOf(${q('[data-bookmark]')}); return all[i + 1] === ${q('[data-bookmark-undo]')} && all[i + 2] === ${q('[data-bookmark-list]')} && /^More actions/.test(all[i + 3].getAttribute('aria-label')); })()`));
    t.ok('...it keeps what finds the place again', first?.feedGuid === LONG_SHOW.guid && first.itemGuid === TALK.guid && first.enclosureUrl === TALK.enclosure && first.episodeTitle === TALK.title && first.showTitle === LONG_SHOW.title && Math.abs(first.durationSec - 3600) < 1 && first.t >= 200 && first.t < 230 && !!first.id && !!first.at && !first.video, JSON.stringify(first));
    await click('[data-bookmark-undo]');
    t.ok('UNDO takes it back and says so', await until(`${LINE} === 'Bookmark removed' && ${MARKS}.length === 0`, 3000));
    t.ok('...its id and the time stay, for a later sync', await js(`(() => { const g = JSON.parse(localStorage.getItem('${KEY}')).gone; return g.length === 1 && g[0].id === ${JSON.stringify(first?.id)} && g[0].gone > 0; })()`));
    t.ok('...the focus is on the button', await js(`document.activeElement === ${q('[data-bookmark]')}`));
    await click('[data-bookmark]'); await click('[data-bookmark]');
    t.ok('a double tap is one bookmark, and its UNDO is still there', await until(`${MARKS}.length === 1 && !!${q('[data-bookmark-undo]')}`, 3000));
    await page.skip(9000);
    t.ok('the line goes away by itself', await until(`!${q('[data-bookmark-line]')} && ${q('[data-bookmark]')}.dataset.bookmark === ''`, 3000));
    // Up Next goes on with no network: the next file cannot say its length, and the last one's is there.
    await js(`[...document.querySelectorAll('[data-fullscreen-player] button[aria-label="Next in queue"]')].find((b) => b.offsetParent).click(), 1`);
    await until(`JSON.parse(localStorage.getItem('bmb:now_playing') ?? '{}').episode?.guid === ${JSON.stringify(QUEUED.guid)} && !!${q('[data-bookmark]')}`, 5000);
    await click('[data-bookmark]');
    t.ok('a tap before the next file has its length keeps no other length', await until(`${MARKS}[0]?.itemGuid === ${JSON.stringify(QUEUED.guid)}`, 3000) && await js(`!('durationSec' in ${MARKS}[0])`), JSON.stringify(await js(`${MARKS}[0]`)));
    await click('[data-bookmark-undo]');
    await until(`${MARKS}.length === 1`, 3000);
    await online(true);
    section('3. After a reload');
    const kept = await js(`${MARKS}[0]`);
    await go(episodeUrl(LONG_SHOW, TALK));
    await until(`!!${q(MINI_BAR)}`, 20000);
    t.equal('the bookmark is there', await js(`${MARKS}[0]`), kept);
    await openPlayer();
    await until(`!!${q('[data-bookmark]')}`, 10000);
    await js(`${q('[data-bookmark]')}.click()`);
    t.ok('a tap at the same place says that it is there', await until(`/^(Already b|B)ookmarked at /.test(${LINE})`, 3000), await js(LINE));
    await click('[data-bookmark-list]');
    t.ok('LIST opens My clips on the bookmarks, under the pinned bar, with the player away', await until(`location.pathname === '/podcasts/clips' && !!${q('[data-clip-bookmark]')} && (() => { const r = ${q('[data-clip-bookmarks]')}.getBoundingClientRect(); return r.top >= document.querySelector('nav[aria-label="Podcasts"]').getBoundingClientRect().bottom && r.top < innerHeight / 2; })()`, 20000), await js(`JSON.stringify([location.pathname, ${q('[data-clip-bookmarks]')}?.getBoundingClientRect().top])`));
    t.ok('...the focus is on its heading', await until(`document.activeElement?.innerText === 'Bookmarks'`, 5000));
  }
  if (runs(4)) {
    section('4. MAKE A CLIP while something else is in the player');
      await fresh(seed([mark]));
    // The bookmark's episode stands second in Up Next: a start of it would put it first.
    await js(`localStorage.setItem('bmb:listen_queue:guest', ${JSON.stringify(JSON.stringify([queued(TALK_B, QUEUED), queued(LONG_SHOW, TALK)]))}), 1`);
    t.ok('another episode plays', await playEpisode(TALK_A, OTHER, 100));
    // In the app, not by a load: what plays plays on.
    await js(`(() => { const a = [...document.querySelectorAll('a[href="/podcasts"]')].find((x) => x.offsetParent); a?.click(); return !!a; })()`);
    await until(`!![...document.querySelectorAll('a[href="/podcasts/clips"]')].find((x) => x.offsetParent)`, 15000);
    await js(`[...document.querySelectorAll('a[href="/podcasts/clips"]')].find((x) => x.offsetParent).click(), 1`);
    t.ok('...and plays on in My clips', await until(`!!${q('[data-clip-bookmark-make]')} && ${PLAYS}`, 20000));
    t.ok('the row has the episode, the show, the time, the date and the cover', await js(`(() => { const r = ${q('[data-clip-bookmark]')}; return r.innerText.includes(${JSON.stringify(TALK.title)}) && r.innerText.includes(${JSON.stringify(LONG_SHOW.title)}) && r.innerText.includes('3:20') && r.innerText.includes(String(new Date().getFullYear())) && !!r.querySelector('img, [data-cover]'); })()`), await js(`${q('[data-clip-bookmark]')}.innerText`));
    await js(`${q('[data-clip-bookmarks]')}.scrollIntoView(), 1`);
    await shotAll('my-clips');
    await size(320, 568); await wait(400);
    t.ok('...no sideways scroll at 320 px, and targets of 44 px', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth && [...document.querySelectorAll('[data-clip-bookmark] button')].every((b) => b.offsetHeight >= 44 && b.offsetWidth >= 44)`));
    await shot('my-clips-320');
    await size(390, 844);
    /** What must be the same after the maker: the kept places (not the seconds that tick), the item a reload opens, Up Next. */
    const KEPT = `(() => { const r = JSON.parse(localStorage.getItem('bmb:resume') ?? '{}'); const k = Object.entries(localStorage).filter(([k]) => /^bmb:(play_history|listen_queue|play_list|played)/.test(k)).sort();
      return { places: Object.entries(r).map(([k, v]) => [k, Math.round(v.t / 20)]).sort(), now: JSON.parse(localStorage.getItem('bmb:now_playing') ?? '{}').episode?.guid, rest: k }; })()`;
    t.ok('the clip maker opens', await make());
    const was = await js(KEPT);
    t.equal('(Up Next has two episodes)', JSON.parse(was.rest.find(([k]) => k.startsWith('bmb:listen_queue'))?.[1] ?? '[]').map((x) => x.episode.title), [QUEUED.title, TALK.title]);
    t.equal('...END is the bookmark, START 60 s before it', await js(TIMES), ['2:20', '3:20']);
    t.ok('...nothing plays', await until(`!(${PLAYS})`, 3000) && (await wait(700), !(await js(PLAYS))));
    t.ok('...with the transcript and the length of the episode', await until(`!!${q('[data-clip-lines-open]')} && Number(${q('[data-clip-sheet] input[type=range]')}?.max) > 3500`, 15000));
    t.ok('...and no word of a changed file', await js(`!${q('[data-clip-bookmark-moved]')}`));
    await shotAll('maker');
    await js(`document.querySelector('[data-clip-box=start] button[aria-label^="Play the clip"]')?.click(), 1`);
    t.ok('...▶ plays from START', await until(`${PLAYS} && (${SOUND}).currentTime >= 139.5 && (${SOUND}).currentTime < 160`, 20000), await js(`(${SOUND}).currentTime`));
    await click('[data-clip-cancel]');
    t.ok('closed with no change: no question', await until(`!${q('[data-clip-sheet]')}`, 5000));
    t.ok('...the bookmark is still there', await js(`!!${q('[data-clip-bookmark]')} && ${MARKS}.length === 1`));
    const place = `(() => { const m = /(\\d+):(\\d\\d)\\s/.exec(${q(MINI_BAR)}.parentElement.innerText); return m ? m[1] * 60 + +m[2] : -1; })()`;
    t.ok('...the player is back at what played, paused, at its place', await until(`(() => { const e = ${SOUND}; return !!e && e.paused && ${place} >= 100 && ${place} < 140 && ${q(MINI_BAR)}.parentElement.innerText.includes(${JSON.stringify(OTHER.title)}); })()`, 15000), await js(`JSON.stringify([${place}, ${q(MINI_BAR)}?.parentElement.innerText])`));
    t.equal('...the kept places, the history, Up Next and what a reload opens are as before', await js(KEPT), was);
    t.ok('...the focus is back on MAKE A CLIP', await js(`document.activeElement === ${q('[data-clip-bookmark-make]')}`), await js(`document.activeElement?.outerHTML.slice(0, 120)`));
    await js(`[...document.querySelectorAll('button[aria-label="Play"]')].find((b) => b.offsetParent).click(), 1`);
    t.ok('...and ▶ goes on from there', await until(`${PLAYS} && (${SOUND}).currentTime >= 100 && (${SOUND}).currentTime < 150 && !(${SOUND}).currentSrc.includes('long-show')`, 15000), await js(`JSON.stringify([(${SOUND})?.currentTime, (${SOUND})?.currentSrc])`));

    section('5. SAVE');
    await go(`${APP}/podcasts/clips`);
    await until(`!!${q('[data-clip-bookmark-make]')}`, 20000);
    t.ok('the maker opens after a load too', await make());
    await until(`${TIMES}.join() === '2:20,3:20'`, 3000);
    const id = await saveClip({ js, until }, 'From a bookmark');
    const row = id && (await db.query('select start_sec, end_sec, title from community_clips where id = $1', [id])).rows[0];
    t.equal('the clip has the times', row && [Number(row.start_sec), Number(row.end_sec), row.title], [140, 200, 'From a bookmark']);
    t.ok('...the bookmark is gone, under the open window', await js(`${MARKS}.length === 0 && !${q('[data-clip-bookmark]')}`));
    await click('[data-clip-done]');
    t.ok('...the clip is in My clips, and the list says how to add a bookmark', await until(`!${q('[data-clip-sheet]')} && !!${q(`[data-my-clip="${id}"]`)} && !!${q('[data-clip-bookmarks-empty]')}`, 15000));
    t.ok('...the focus is on the heading of the bookmarks', await until(`document.activeElement?.innerText === 'Bookmarks'`, 3000), await js(`document.activeElement?.outerHTML.slice(0, 120)`));
    await shot('my-clips-empty');
  }
  if (runs(6)) {
    section('6. A bookmark made on Video');
    await fresh();
    t.ok('the episode is there', await playEpisode(VIDEO_SHOW, EXTRA) && await openPlayer());
    const VIDEO = `[...document.querySelectorAll('[data-video-toggle] button')].find((b) => b.offsetParent && b.textContent.includes('Video'))`;
    await until(`!!(${VIDEO})`, 15000);
    await js(`(${VIDEO}).click(), 1`);
    await until(`(() => { const v = ${q('video')}; return !!v && !v.paused && v.videoWidth > 0; })()`, 20000);
    await js(`${q('video')}.currentTime = 90, 1`);
    await until(`${q('video')}.currentTime >= 90 && ${q('video')}.readyState > 2`, 10000);
    await wait(1200);
    await click('[data-bookmark]');
    t.ok('it keeps the file', await until(`${MARKS}[0]?.video?.file === 'alternate'`, 3000), JSON.stringify(await js(`${MARKS}[0]`)));
    t.ok('...and nothing of the picture lies over UNDO and LIST', await js(`[...document.querySelectorAll('[data-bookmark-line] button')].length === 2 && [...document.querySelectorAll('[data-bookmark-line] button')].every((b) => { const r = b.getBoundingClientRect(); return [0.1, 0.5, 0.9].every((x) => b.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2))); })`));
    await shotAll('player-video-tapped');
    await toMyClips();
    t.ok('the maker has the picture', await make() && await until(`!!${q('[data-clip-picture=sheet] video')}`, 20000));
    t.ok('...and nothing plays', !(await js(PLAYS)));
    t.equal('...at the times', await js(TIMES), [clock((await js(`${MARKS}[0].t`)) - 60), clock(await js(`${MARKS}[0].t`))]);
    await shot('maker-video');

    // The feed has another file for the picture now: that one is in the maker, not the old address.
    const old = await js(`${MARKS}[0]`);
    const newUrl = old.video.url;
    await fresh(seed([{ ...old, video: { ...old.video, url: newUrl.replace(/([^/]+)$/, 'old-$1') } }]));
    await toMyClips();
    t.ok('a video that the feed replaced: the maker takes the file of the feed', await make() && await until(`${q('[data-clip-picture=sheet] video')}?.src === ${JSON.stringify(newUrl)}`, 15000), await js(`${q('[data-clip-picture=sheet] video')}?.src`));
  }
  if (runs(7)) {
    section('7. The list');
    await fresh(seed([{ ...mark, id: 'c', at: Date.now() - 1000, durationSec: 3500 }, { ...mark, id: 'b', at: Date.now() - 2000, itemGuid: 'no-such-item' }, { ...mark, id: 'a', at: Date.now() - 3000, feedGuid: TALK_A.guid, itemGuid: OTHER.guid, episodeTitle: OTHER.title, showTitle: TALK_A.title }]));
    await toMyClips();
    const ORDER = `[...document.querySelectorAll('[data-clip-bookmark], [data-clip-bookmark-removed]')].map((e) => e.dataset.clipBookmark ?? '-' + e.dataset.clipBookmarkRemoved).join()`;
    t.ok('newest first', await until(`${ORDER} === 'c,b,a'`, 10000), await js(ORDER));
    await click('[data-clip-bookmark=b] [data-clip-bookmark-remove]');
    t.ok('Remove leaves UNDO in the place of the row, with the focus', await until(`${ORDER} === 'c,-b,a' && document.activeElement === ${q('[data-clip-bookmark-undo]')} && ${MARKS}.length === 2`, 3000), await js(ORDER));
    await shot('my-clips-removed');
    await click('[data-clip-bookmark-undo]');
    t.ok('...and UNDO puts it back, with the focus', await until(`${ORDER} === 'c,b,a' && document.activeElement === ${q('[data-clip-bookmark=b] [data-clip-bookmark-remove]')} && ${MARKS}.length === 3`, 3000), await js(ORDER));
    await click('[data-clip-bookmark=b] [data-clip-bookmark-make]');
    t.ok('an episode that is not in the feed any more', await until(`!!${q('[data-clip-bookmark=b] [data-clip-bookmark-problem=gone]')}`, 20000), await js(`${q('[data-clip-bookmark-problem]')}?.innerText`));
    await online(false);
    await click('[data-clip-bookmark=a] [data-clip-bookmark-make]');
    // Of a show that this page has not read: one that it has read opens with no network too.
    t.ok('one that cannot be read now is not called gone', await until(`!!${q('[data-clip-bookmark=a] [data-clip-bookmark-problem=unread]')}`, 20000), await js(`${q('[data-clip-bookmark-problem]')}?.innerText`));
    await online(true);
    await shot('my-clips-problem');
    await click('[data-clip-bookmark=c] [data-clip-bookmark-make]');
    t.ok('a file with another length says that the place can be wrong', await until(`!!${q('[data-clip-bookmark-moved]')}`, 20000));
    await shot('maker-moved');
    await click('[data-clip-cancel]');
    await until(`!${q('[data-clip-sheet]')}`, 5000);

    // Podcast Index has not read it yet, and the feed has it: the app lists such an episode.
    await fresh(seed([mark]));
    await toMyClips();
    await js(`(() => { const f = window.fetch; window.fetch = (u, ...o) => (String(u?.url ?? u).includes('/api/episode-by-guid') ? Promise.resolve(new Response('{"error":"not found"}', { status: 404, headers: { 'content-type': 'application/json' } })) : f(u, ...o)); return 1; })()`);
    t.ok('an episode that Podcast Index does not have yet is found in its feed', await make() && await until(`${TIMES}.join() === '2:20,3:20'`, 3000), await js(`${q('[data-clip-bookmark-problem]')}?.innerText`));

    await send('Network.setBlockedURLs', { urls: ['*media.fixed.e2e.example*'] });
    await fresh(seed([mark]));
    await toMyClips();
    await make();
    await js(`${q('[data-clip-toggle]')}.click(), 1`);
    t.ok('a file that does not load: the maker says so', await until(`!!(${q('[data-clip-error-line]')}?.innerText || ${q('[data-clip-waiting]')}?.innerText)`, 20000));
    await shot('maker-no-file');
    await send('Network.setBlockedURLs', { urls: [] });
  }
  if (runs(8)) {
    section('8. A full list, and a device that cannot keep it');
    await fresh(seed(Array.from({ length: 200 }, (_, i) => ({ ...mark, id: `f${i}`, itemGuid: `other-${i}` }))));
    t.ok('an episode plays', await playEpisode(LONG_SHOW, TALK, 200) && await openPlayer() && await until(`!!${q('[data-bookmark]')}`, 10000));
    await click('[data-bookmark]');
    t.ok('a full list says so and loses none', await until(`/^Your list is full \\(200\\)/.test(${LINE}) && ${MARKS}.length === 200`, 3000), await js(LINE));
    await page.skip(9000);
    t.ok('...and that stays until it is put away', await js(`!!${q('[data-bookmark-line]')}`));
    await js(`(() => { localStorage.removeItem('${KEY}'); const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === '${KEY}') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; return 1; })()`);
    await click('[data-bookmark]');
    t.ok('a device that cannot keep it says so', await until(`/could not keep it/.test(${LINE})`, 3000), await js(LINE));
    await shot('player-not-kept');
  }
  if (runs(9)) {
    section('9. Signed in, with a wallet: the fullest bar');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const no = async () => { throw new Error('e2e: nothing is signed or paid here'); };
      window.nostr = { getPublicKey: async () => '${'ab'.repeat(32)}', signEvent: no, nip44: { encrypt: no, decrypt: no }, nip04: { encrypt: no, decrypt: no } };
      window.webln = { enable: async () => {}, isEnabled: async () => true, getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance'] }), getBalance: async () => ({ balance: 1234567 }), keysend: no, sendPayment: no, makeInvoice: no };
    })();` });
    const { npubEncode } = await import('nostr-tools/nip19');
    const npub = npubEncode('ab'.repeat(32));
    await fresh({ 'bmb:npub': npub, 'bmb:signer': 'nip07' });
    t.ok('the episode plays', await playEpisode(LONG_SHOW, TALK, 200));
    // The wallet is connected as a person does it, and pays nothing.
    const CONNECT = 'button[aria-label="Connect Lightning wallet"]';
    const PICK = `[...document.querySelectorAll('[role="dialog"] button')].find((b) => /webln/i.test(b.textContent))`;
    await until(`!!${q(CONNECT)}`, 10000);
    await click(CONNECT);
    await until(`!!(${PICK})`, 10000);
    await js(`(${PICK}).click(), 1`);
    t.ok('a wallet connects', await until(`!!${q('header button[aria-label="Manage Lightning wallet"]')} && !${q('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')}`, 10000));
    await wait(400);
    await openPlayer();
    t.ok('the bar has the balance and the account', await until(`(() => { const n = ${BAR}.all.map((b) => b.name).join('|'); return /Manage Lightning wallet/.test(n) && /account/i.test(n); })()`, 20000), JSON.stringify((await js(BAR)).all.map((b) => b.name)));
    for (const [w, h] of [[414, 896], [390, 844], [320, 568]]) {
      await size(w, h);
      await wait(500);
      await barIsGood(`${w} x ${h}, signed in with 1,234,567 sats`);
      await shot(`player-signed-in-${w}`);
    }
  }
  t.equal('nothing threw in Chrome', exceptions, []);

  if (runs(10)) if (webkitHere()) {
    section('10. The short way in WebKit, the engine of the iPhone');
    // It has no address of an outside host: the sound comes from this machine by its own address.
    const host = /127\.0\.0\.1:\d+/.exec(media.args[0])[0];
    const { browser, page: w } = await launchWebKit();
    try {
      const threw = [];
      // The relays of a test server are the dead port 9 of this machine; this engine throws there.
      w.on('pageerror', (e) => { if (!/WebSocket port 9 blocked/.test(String(e))) threw.push(String(e).slice(0, 300)); });
      await w.addInitScript(({ host }) => {
        // React sets the attribute, the player the property.
        const local = (u) => String(u).replace(/^https?:\/\/[a-z.]*fixed\.e2e\.example/, `http://${host}`);
        const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
        Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...d, set(v) { d.set.call(this, local(v)); } });
        HTMLMediaElement.prototype.setAttribute = function (k, v) { return Element.prototype.setAttribute.call(this, k, k === 'src' ? local(v) : v); };
      }, { host });
      await w.addInitScript({ content: SEEN_WHATS_NEW });
      const d = {
        js: (x) => w.evaluate(x),
        until: async (x, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await w.evaluate(x).catch(() => false)) return true; return false; },
      };
      await w.goto(episodeUrl(LONG_SHOW, TALK));
      await d.until(`!!(${PLAY})`, 30000);
      await d.js(`(${PLAY}).id = 'e2e-play'`);
      await w.locator('#e2e-play').tap();
      t.ok('an episode plays', await d.until(PLAYS, 20000), await d.js(`JSON.stringify([...document.querySelectorAll('audio')].map((a) => [a.src, a.error?.code, a.readyState]))`));
      // This engine drops a seek that is asked before it knows the length.
      await d.until(`(${SOUND}).duration > 3000`, 10000);
      await d.js(`(${SOUND}).currentTime = 200, 1`);
      t.ok('(it is at 3:20)', await d.until(`(${SOUND}).currentTime >= 200.5`, 10000), await d.js(`JSON.stringify([(${SOUND}).currentTime, (${SOUND}).duration, (${SOUND}).currentSrc])`));
      await w.locator(MINI_BAR).click();
      await d.until(`!!${q('[data-bookmark]')}`, 10000);
      await wait(1200);
      await w.locator('[data-bookmark]').tap();
      t.ok('a tap of a finger bookmarks, and the sound goes on', await d.until(`/^Bookmarked at 3:2\\d$/.test(${LINE}) && ${PLAYS}`, 5000), await d.js(LINE));
      await w.goto(`${APP}/podcasts/clips`);
      t.ok('after a load it is in the list', await d.until(`!!${q('[data-clip-bookmark-make]')}`, 20000));
      const at = await d.js(`${MARKS}[0].t`);
      await w.locator('[data-clip-bookmark-make]').tap();
      t.ok('MAKE A CLIP opens at its times', await d.until(`${TIMES}.join() === '${clock(at - 60)},${clock(at)}'`, 20000), JSON.stringify(await d.js(TIMES)));
      t.ok('...and nothing plays', !(await d.js(PLAYS)));
      await w.locator('[data-clip-cancel]').tap();
      t.ok('closed: the bookmark is still there', await d.until(`!${q('[data-clip-sheet]')} && !!${q('[data-clip-bookmark]')}`, 5000));
      await w.locator('[data-clip-bookmark-make]').tap();
      await d.until(`!!${q('[data-clip-sheet]')}`, 20000);
      const saved = await saveClip(d, 'From WebKit');
      t.ok('saved: it is gone', !!saved && await d.until(`${MARKS}.length === 0 && !${q('[data-clip-bookmark]')}`, 5000));
      t.equal('nothing threw in WebKit', threw, []);
    } finally { await browser.close(); }
  } else console.log('\n10. WebKit is not on this machine: left out');
} finally {
  if (made.length) await db.query('delete from community_clips where id = any($1)', [made]);
  await db.end();
  media.close();
}
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

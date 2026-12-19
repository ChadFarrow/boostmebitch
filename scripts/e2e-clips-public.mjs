// `/clips`, the public page of every listener clip, in a real browser (docs/ui.md, "Clips").
//
// ASKED FOR (Chad, 2026-12-19): "a page that I can point people to say, hey, all the clips
// that are made on this site live here", and an RSS feed of the same list for other apps.
//
// WHAT IT PINS, at 390 x 844 (mobile: true) and 1280 x 800, signed out:
//   1. The page lists EVERY clip, newest first, past the 50 of one page: SHOW MORE adds the
//      rest with no row twice and no row missing, and then goes away. Two clips of one
//      millisecond sit across the page edge, the pair a time-only cursor would lose.
//   2. Each row names the show, the episode and the maker.
//   3. No signature is asked for: the page never calls a NIP-07 signer, though one is there
//      (Podcasts › Clips does, for My clips; this page is for strangers).
//   4. The feed is linked twice, `<link rel="alternate">` and a link a person can press, and
//      the address answers RSS with the same number of clips.
//   5. The Podcasts tab is lit; the links are at least 24 high, SHOW MORE 44; no sideways scroll.
//   6. ▶ plays a clip from its START on the page itself (candr 017, through Podcast Index).
//   7. A list that cannot be read says so, and a failed SHOW MORE keeps the rows.
//   8. Podcasts › Clips still has New clips (with the same SHOW MORE) and My clips.
//   9. Nothing throws.
//
// 53 rows go straight into a LOCAL Postgres, and the script deletes them at the end. It needs
// the network for 6 (Podcast Index and the audio, by GET).
//
//   COMMUNITY_DB_URL=<LOCAL postgres> NEXT_PUBLIC_CLIPS=on npm run e2e:server -- dev -p 3123
//   COMMUNITY_DB_URL=<the same> APP_URL=http://localhost:3123 npm run e2e:clipspublic
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const DB_URL = localDbUrl();
if (!DB_URL) { console.error('COMMUNITY_DB_URL (a LOCAL Postgres) is needed'); process.exit(2); }
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start the dev server with NEXT_PUBLIC_CLIPS=on and a local COMMUNITY_DB_URL.`);

const CANDR = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const CANDR_017 = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';
const COUNT = 53;
const t = checker();
const section = (s) => console.log(`\n${s}`);

const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
const owner = randomBytes(32).toString('hex');
const left = Number((await db.query(`select count(*) from community_clips where deleted_at is null and visibility = 'public'`)).rows[0].count);
if (left) { console.error(`This local database already holds ${left} public clips: the counts need an empty one.`); await db.end(); process.exit(2); }
const ids = Array.from({ length: COUNT }, (_, i) => `e2e${String(i).padStart(7, '0')}`);
const base = Date.now() - 3600_000;
// Clips 2 and 3 share one millisecond: the 50th and 51st of the newest-first list.
const at = (i) => new Date(base + (i === 3 ? 2 : i) * 1000);
const cleanup = async () => { await db.query('delete from community_clips where owner_pubkey = $1', [owner]); await db.end(); };
for (const [i, id] of ids.entries()) {
  await db.query(
    `insert into community_clips (id, owner_pubkey, owner_name, feed_guid, item_guid, enclosure_url, duration_sec, start_sec, end_sec, title, snapshot, created_at, updated_at)
     values ($1,$2,'e2e maker',$3,$4,'https://example.com/ep.mp3',7200,$5,$6,$7,$8,$9,$9)`,
    [id, owner, CANDR, CANDR_017, 300 + i, 308 + i, `public clip ${i}`,
      { episodeTitle: 'Episode seventeen', showTitle: 'Chad and Reed', feedUrl: 'https://example.com/rss' }, at(i)],
  );
}
const newestFirst = ids.slice().reverse();

try {
  const { page } = await launchChrome({ name: 'clipspublic', autoplay: true, args: ['--disable-gpu'] });
  const { send, js, until } = page;
  const exceptions = [];
  page.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `${SEEN_WHATS_NEW};
    window.__signerCalls = 0;
    window.nostr = { getPublicKey: async () => { window.__signerCalls++; throw new Error('no'); }, signEvent: async () => { window.__signerCalls++; throw new Error('no'); } };
    window.__failClips = false; window.__clipReads = [];
    const f = window.fetch.bind(window);
    window.fetch = (u, o) => { const s = String(u?.url ?? u); if (s.includes('/api/clips')) { window.__clipReads.push(s); if (window.__failClips) return Promise.reject(new TypeError('offline')); } return f(u, o); };` });
  const phone = () => send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const desk = () => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const shot = async (name) => {
    if (!process.env.SHOTS_DIR) return;
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const data = r.result?.data ?? r.data;
    if (data) writeFileSync(`${process.env.SHOTS_DIR}/${name}.png`, Buffer.from(data, 'base64'));
  };
  const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
  const rows = (root = '[data-clips-page]') => js(`[...document.querySelectorAll('${root} [data-clip-row]')].map((e) => e.getAttribute('data-clip-row'))`);
  const high = (sel) => js(`Math.round(${q(sel)}?.getBoundingClientRect().height ?? 0)`);
  const press = async (sel) => {
    await js(`${q(sel)}?.scrollIntoView({ block: 'center' })`);
    await wait(250);
    const p = await js(`(() => { const e = ${q(sel)}; if (!e) return null; const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const top = document.elementFromPoint(x, y); return e === top || e.contains(top) ? { x, y } : null; })()`);
    if (!p) return false;
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    return true;
  };
  const noSideways = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);

  for (const [name, size] of [['phone', phone], ['desktop', desk]]) {
    section(`${name}: the list, past one page`);
    await size();
    await send('Page.navigate', { url: `${APP}/clips` });
    t.ok('50 rows load', await until(`document.querySelectorAll('[data-clips-page] [data-clip-row]').length === 50`, 30000));
    await shot(`clips-${name}`);
    t.equal('newest first', (await rows()).slice(0, 3), newestFirst.slice(0, 3));
    t.ok('a row names the show, the episode and the maker', await until(`(() => { const s = ${q('[data-clip-row]')}.innerText;
      return s.includes('Chad and Reed') && s.includes('Episode seventeen') && s.includes('Clipped by e2e maker') && !/verified/i.test(s); })()`, 15000),
    await js(`${q('[data-clip-row]')}.innerText`));
    t.equal('the Podcasts tab is lit', await js(`[...new Set([...document.querySelectorAll('nav a[aria-current="page"]')].map((a) => a.innerText.trim().toUpperCase()).filter(Boolean))].join()`), 'PODCASTS');
    t.ok('SHOW MORE is 44 high', (await high('[data-clips-more]')) >= 44);
    t.ok('no sideways scroll', await noSideways());
    t.ok('SHOW MORE is pressed', await press('[data-clips-more]'));
    t.ok(`all ${COUNT} rows show`, await until(`document.querySelectorAll('[data-clips-page] [data-clip-row]').length === ${COUNT}`, 10000), String((await rows()).length));
    t.equal('no row twice, none missing, in order', await rows(), newestFirst);
    t.ok('SHOW MORE is gone', await js(`!${q('[data-clips-more]')}`));
    t.ok('the feed link and the My clips link are at least 24 high', (await high('[data-clips-feed-link]')) >= 24 && (await high('[data-clips-mine-link]')) >= 24);
    await js(`window.scrollTo(0, document.body.scrollHeight)`);
    await wait(300);
    await shot(`clips-${name}-end`);
    t.equal('no signature was asked for', await js(`window.__signerCalls`), 0);
  }

  section('the feed');
  const href = await js(`${q('link[rel=alternate][type="application/rss+xml"]')}?.getAttribute('href') ?? ''`);
  t.equal('the page names the feed in its head', href, '/feeds/clips.xml');
  t.equal('...and in a link', await js(`${q('[data-clips-feed-link]')}.getAttribute('href')`), href);
  const feed = await js(`fetch(${JSON.stringify(href)}).then(async (r) => { const d = new DOMParser().parseFromString(await r.text(), 'application/xml');
    return { ok: r.status, bad: !!d.querySelector('parsererror'), n: d.querySelectorAll('item').length, first: d.querySelector('item title')?.textContent }; })`);
  t.equal('a browser parses it, with every clip, newest first', feed, { ok: 200, bad: false, n: COUNT, first: `public clip ${COUNT - 1}` });

  section('▶ on the page');
  await phone();
  await send('Page.navigate', { url: `${APP}/clips` });
  await until(`document.querySelectorAll('[data-clips-page] [data-clip-row]').length === 50`, 30000);
  t.ok('▶ is pressed', await press(`[data-clip-row-play="${newestFirst[0]}"]`));
  const start = 300 + COUNT - 1;
  t.ok('the clip plays from its START', await until(`(() => { const a = document.querySelector('audio'); return !!a && !a.paused && a.currentTime >= ${start} && a.currentTime < ${start + 8}; })()`, 30000),
    await js(`JSON.stringify([document.querySelector('audio')?.currentTime, document.querySelector('audio')?.paused])`));
  t.equal('...on /clips itself', await js(`location.pathname`), '/clips');
  await js(`document.querySelector('audio')?.pause()`);

  section('a list that cannot be read');
  await js(`window.__failClips = true`);
  t.ok('SHOW MORE is pressed', await press('[data-clips-more]'));
  t.ok('a failed SHOW MORE says so', await until(`/could not be loaded/.test(${q('[data-clips-page] [role=alert]')}?.innerText ?? '')`, 5000));
  t.equal('...and keeps the rows and the button', [(await rows()).length, await js(`!!${q('[data-clips-more]')} && !${q('[data-clips-more]')}.disabled`)], [50, true]);
  await js(`window.__failClips = false`);
  await press('[data-clips-more]');
  t.ok('a second press loads them and clears the message', await until(`document.querySelectorAll('[data-clips-page] [data-clip-row]').length === ${COUNT} && !${q('[data-clips-page] [role=alert]')}`, 10000));
  const { identifier } = (await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__failClips = true;' })).result ?? {};
  await send('Page.navigate', { url: `${APP}/clips` });
  t.ok('a first read that fails says so, never "No clips yet."', await until(`/could not be loaded/.test(${q('[data-clips-page] [role=alert]')}?.innerText ?? '')`, 15000)
    && await js(`!/No clips yet/.test(document.body.innerText)`));
  await shot('clips-phone-failed');
  if (identifier) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  section('Podcasts › Clips');
  await send('Page.navigate', { url: `${APP}/podcasts/clips` });
  t.ok('New clips has the same first page', await until(`document.querySelectorAll('[data-recent-clips] [data-clip-row]').length === 50 && !!${q('[data-recent-clips] [data-clips-more]')}`, 30000));
  t.ok('My clips is there', await js(`/my clips/i.test(document.body.innerText)`));
  t.ok('no sideways scroll', await noSideways());
  await shot('podcasts-clips-phone');

  t.equal('nothing threw', exceptions, []);
} finally {
  await cleanup();
}
console.log(`\n${t.count - t.fails}/${t.count} ok`);
await exit(t.fails ? 1 : 0);

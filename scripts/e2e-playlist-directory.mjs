// `e2e:playlistdir` — the playlist directory in a real browser: `/playlists`' last
// line and `/playlists/directory` (Chad, 2026-12-16), at 1280 x 800 and at a phone's
// 390 x 844 (CDP device emulation, mobile: true).
//
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on COMMUNITY_DB_URL=postgres://…(local) npm run dev -- -p 5101
//   APP_URL=http://localhost:5101 npm run e2e:playlistdir
//
// It reads only: no sign-in, no write, no relay (the Nostr row is off unless
// NEXT_PUBLIC_NOSTR_PLAYLISTS=on, and this script does not turn it on). The curated
// count reads /api/publisher, so the server needs the PI read key in .env.local.
//
// What it checks:
// - /playlists ends with one line: both OPML links ABSOLUTE on the feed origin, by
//   name (no raw address on the page), and the directory link, which lands there;
// - the directory: one source row per source, each count a number once read; a
//   source whose read fails says "couldn't count these" with RETRY and no number,
//   and RETRY counts it; the spec link, both OPML addresses and the Nostr filter;
// - at phone width: no sideways scroll on either page, every new link and RETRY at
//   least 24 x 24 CSS px.
import { existsSync, readFileSync } from 'node:fs';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = (process.env.APP_URL || 'http://localhost:5101').replace(/\/$/, '');
const ORIGIN = (process.env.NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN || 'https://www.boostmebuddy.com').replace(/\/$/, '');
const WANT = {
  playlistsOpml: `${ORIGIN}/feeds/playlists.opml`,
  directoryOpml: `${ORIGIN}/feeds/directory.opml`,
  spec: 'https://github.com/ChadFarrow/PC20-Nostr/blob/main/pc20-playlists.md',
  filter: '{"kinds":[30333]}',
};
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';
// The apps' fixed lists, read from the source the page reads.
const APPS_SRC = readFileSync(new URL('../lib/curated-playlists.ts', import.meta.url), 'utf8');

await requireApp(`${APP}/playlists`, `no app at ${APP}: start the dev server (see this script's header)`);
const t = checker();
const browser = await launchChrome({ name: 'playlistdir' });
const { send, js, tap, until } = browser.page;
await send('Network.enable');

async function load(path) {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear();
    if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});`);
  await send('Page.navigate', { url: `${APP}${path}` });
  await until('document.readyState === "complete"');
}
const block = (urls) => send('Network.setBlockedURLs', { urls });
const countOf = (key) => js(`(() => {
  const el = document.querySelector('[data-directory-source="${key}"] [data-directory-count]');
  return el ? { state: el.dataset.directoryCount, text: el.textContent.trim() } : null;
})()`);
const sourcesDone = () => until(`[...document.querySelectorAll('[data-directory-count]')].every((e) => e.dataset.directoryCount !== 'loading')
  && document.querySelectorAll('[data-directory-count]').length > 0`, 90_000);

async function layout(label) {
  const m = await js(`(() => {
    const d = document.documentElement;
    const small = [...document.querySelectorAll('[data-directory-link], [data-directory-line-link], [data-directory-source] button')]
      .map((e) => { const r = e.getBoundingClientRect(); return { t: e.textContent.trim().slice(0, 30), w: r.width, h: r.height }; })
      .filter((r) => r.w > 0 && (r.w < 24 || r.h < 24));
    return { sw: d.scrollWidth, cw: d.clientWidth, small };
  })()`);
  t.ok(`${label}: no sideways scroll (scrollWidth ${m.sw} <= clientWidth ${m.cw})`, m.sw <= m.cw);
  t.ok(`${label}: every new link and button is at least 24 x 24`, m.small.length === 0, JSON.stringify(m.small));
}

for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
  const w = mobile ? 'phone' : 'desktop';
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile });

  // ── /playlists: the last line ──
  await load('/playlists');
  t.ok(`${w} /playlists: the directory line is there`, await until('!!document.querySelector("[data-playlist-directory-line]")'));
  const line = await js(`(() => {
    const p = document.querySelector('[data-playlist-directory-line]');
    const a = (k) => p.querySelector('[data-directory-line-link="' + k + '"]');
    return {
      playlists: a('playlists-opml')?.href, directory: a('directory-opml')?.href, page: a('directory')?.getAttribute('href'),
      last: !p.nextElementSibling, raw: /\\.opml/.test(p.textContent), text: p.textContent,
    };
  })()`);
  t.equal(`${w} /playlists: list A's link is absolute on the feed origin`, line.playlists, WANT.playlistsOpml);
  t.equal(`${w} /playlists: list B's link is absolute on the feed origin`, line.directory, WANT.directoryOpml);
  t.equal(`${w} /playlists: the directory link`, line.page, '/playlists/directory');
  t.ok(`${w} /playlists: the line is the page's last element`, line.last);
  t.ok(`${w} /playlists: no raw OPML address on the page`, !line.raw, line.text);
  await layout(`${w} /playlists`);
  // The press lands on the directory.
  await js(`document.querySelector('[data-directory-line-link="directory"]').scrollIntoView()`);
  await tap(`document.querySelector('[data-directory-line-link="directory"]')`);
  t.ok(`${w} /playlists: the directory link lands on /playlists/directory`,
    await until(`location.pathname === '/playlists/directory' && !!document.querySelector('[data-directory-source]')`));

  // ── /playlists/directory ──
  await load('/playlists/directory');
  t.ok(`${w} directory: the page heading`, await until(`document.querySelector('h1')?.textContent.trim() === 'directory.'`));
  t.ok(`${w} directory: every source is counted`, await sourcesDone());
  const keys = await js(`[...document.querySelectorAll('[data-directory-source]')].map((e) => e.dataset.directorySource)`);
  const appIds = [...APPS_SRC.matchAll(/^\s{4}id: '([\w-]+)',$/gm)].map((m) => m[1]);
  t.equal(`${w} directory: the sources in order (this site, each app, curated; no Nostr row with the flag off)`, keys, ['here', ...appIds, 'curated']);
  for (const k of keys) {
    const c = await countOf(k);
    t.ok(`${w} directory: "${k}" shows a count (${c?.text})`, c?.state === 'done' && /^(\d[\d,]* playlists?|1 playlist|\d[\d,]* or more)$/.test(c.text), JSON.stringify(c));
  }
  for (const k of ['curated', ...appIds]) {
    const c = await countOf(k);
    t.ok(`${w} directory: "${k}" lists at least one`, c?.state === 'done' && !/^0 /.test(c.text), JSON.stringify(c));
  }
  const links = await js(`(() => {
    const a = (k) => document.querySelector('[data-directory-link="' + k + '"]');
    return {
      spec: a('spec')?.href, specNew: a('spec')?.target === '_blank' && /noopener/.test(a('spec')?.rel ?? ''),
      playlists: a('playlists-opml')?.href, playlistsText: a('playlists-opml')?.textContent.trim(),
      directory: a('directory-opml')?.href, directoryText: a('directory-opml')?.textContent.trim(),
      filter: document.querySelector('[data-directory-filter]')?.textContent.trim(),
      heading: [...document.querySelectorAll('h2')].map((h) => h.textContent.trim()),
    };
  })()`);
  t.equal(`${w} directory: the spec link`, links.spec, WANT.spec);
  t.ok(`${w} directory: the spec opens in a new tab, noopener`, links.specNew);
  t.equal(`${w} directory: list A, shown and linked`, [links.playlists, links.playlistsText], [WANT.playlistsOpml, WANT.playlistsOpml]);
  t.equal(`${w} directory: list B, shown and linked`, [links.directory, links.directoryText], [WANT.directoryOpml, WANT.directoryOpml]);
  t.equal(`${w} directory: the Nostr filter`, links.filter, WANT.filter);
  t.ok(`${w} directory: "List your app's playlists here"`, links.heading.includes("List your app's playlists here"), JSON.stringify(links.heading));
  await layout(`${w} directory`);

  // A read that fails: "couldn't count these" and RETRY, never a number; RETRY counts it.
  await block(['*/api/publisher*', '*/api/community-playlists*']);
  await load('/playlists/directory');
  await sourcesDone();
  for (const k of ['curated', 'here']) {
    const c = await countOf(k);
    t.ok(`${w} directory: "${k}" read fails: couldn't count, no number`, c?.state === 'failed' && /couldn.t count these/.test(c.text) && !/\d/.test(c.text), JSON.stringify(c));
  }
  if (mobile) await layout(`${w} directory, failed reads`);
  await block([]);
  await tap(`document.querySelector('[data-directory-source="curated"] button')`);
  t.ok(`${w} directory: RETRY counts the curated list`, await until(`document.querySelector('[data-directory-source="curated"] [data-directory-count]')?.dataset.directoryCount === 'done'`, 90_000));
  await tap(`document.querySelector('[data-directory-source="here"] button')`);
  t.ok(`${w} directory: RETRY counts this site's playlists`, await until(`document.querySelector('[data-directory-source="here"] [data-directory-count]')?.dataset.directoryCount === 'done'`, 30_000));
}

await wait(100);
console.log(`${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

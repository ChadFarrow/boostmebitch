// A playlist that its owner deleted, in the app's own routes and pages (Chad, 2026-12-29: "If a user deletes a
// playlist on v4vmusic.com we need to remove it from the BMB playlist").
//
// Usage:
//   npm run e2e -- only playlistgone
//
// WHAT IT PINS. The rule itself is `check:curatedgone`'s. Here: every place that shows the Community list asks it.
//   1. `/api/curated-playlists` leaves out the deleted ones, and does not count them.
//   2. `/playlists`: no row, no row with no name, and "couldn't be loaded" counts the unreadable ones only.
//   3. The search, and the OPML directory.
//   4. A shared link (by address and by guid), and a saved favorite: plain words, no RETRY, and the favorite is kept.
//
// WHAT EACH ADDRESS ANSWERS is invented (`CURATED` of scripts/fixed-feeds.mjs): one 404 beside a well host with a
// Podcast Index record that has no title, one 404 that is alone on its host and still has a NAMED record, one 500,
// and one host whose feeds all answer 404. No real playlist is asked, nothing is published and nothing is paid.
import { CURATED, curatedGuid, fixedMedia } from './fixed-feeds.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4078');
await requireApp(APP, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only playlistgone\`.`);
const t = checker();
const of = (...kinds) => CURATED.filter((c) => kinds.includes(c.kind));
const gone = of('deleted', 'lonegone');
const unread = of('down', 'hostgone');
const alive = of('alive');
const [deleted] = of('deleted');
const [named] = of('lonegone');
const urls = (list) => list.map((c) => c.url).sort();
t.ok('the list has every case', of('deleted').length === 1 && of('lonegone').length === 1 && of('down').length === 1 && of('hostgone').length > 1 && alive.length > 3, JSON.stringify(CURATED.map((c) => c.kind)));

console.log('\n1. the route');
const list = await (await fetch(`${APP}/api/curated-playlists`)).json();
t.equal('it names the deleted ones', [...(list.gone ?? [])].sort(), urls(gone));
t.equal('...and does not count them', list.listed, CURATED.length - gone.length);
t.equal('its rows are the ones that answer', list.feeds.map((f) => f.url).sort(), urls(alive));
t.equal('no row without a name', list.feeds.filter((f) => !f.title?.trim()), []);

console.log('\n2. the page');
const media = await fixedMedia();
const { page } = await launchChrome({ name: 'playlistgone', args: ['--disable-gpu', ...media.args] });
const { send, until } = page;
const js = page.jsOrThrow;
for (const d of ['Page', 'Runtime']) await send(`${d}.enable`);
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
const text = () => js('document.body.innerText');
const go = async (path) => { await send('Page.navigate', { url: `${APP}${path}` }); await until('document.readyState === "complete"'); };
await go('/playlists');
t.ok('a playlist that answers has its row', await until(`document.body.innerText.includes(${JSON.stringify(alive[0].title)})`, 30000), (await text()).slice(0, 600));
const shown = await text();
t.equal('every playlist that answers is there', alive.filter((c) => !shown.includes(c.title)).map((c) => c.title), []);
t.ok('the deleted one that Podcast Index still names is not', !new RegExp(`${named.title}\\b`).test(shown), shown.slice(0, 900));
const short = [...shown.matchAll(/(\d+) more couldn.t be loaded/gi)].reduce((n, m) => n + Number(m[1]), 0);
t.equal('"couldn\'t be loaded" counts the unreadable ones, not the deleted ones', short, unread.length);
t.equal('no row has an empty name', await js(`[...document.querySelectorAll('main li')].filter((li) => li.querySelector('button[aria-pressed]') && !li.querySelector('h1, h2, h3, h4, [class*="font-display"]')?.textContent.trim()).length`), 0);

console.log('\n3. the search and the OPML directory');
const search = async (q) => (await (await fetch(`${APP}/api/search?type=playlist&q=${encodeURIComponent(q)}`)).json()).feeds?.map((f) => f.url) ?? [];
let hits = [];
for (let i = 0; i < 20 && !hits.length; i++) { hits = await search(alive[0].title); if (!hits.length) await new Promise((r) => setTimeout(r, 500)); }
t.ok('the search finds one that answers', hits.includes(alive[0].url), JSON.stringify(hits));
t.ok('...and not the deleted one, by its name', !(await search(named.title)).includes(named.url));
const opml = await fetch(`${APP}/feeds/directory.opml`);
const file = await opml.text();
t.equal('the directory answers', opml.status, 200);
t.equal('it names every playlist that is not deleted', [...alive, ...unread].filter((c) => !file.includes(c.url)).map((c) => c.kind), []);
t.equal('...and no deleted one', gone.filter((c) => file.includes(c.url)).map((c) => c.kind), []);

console.log('\n4. a shared link and a saved favorite');
const WORDS = 'Its owner deleted it';
await go(`/?playlist=${encodeURIComponent(deleted.url)}`);
t.ok('the link says that the owner deleted it', await until(`document.querySelector('[data-testid="nostr-playlist-link"]')?.innerText.includes(${JSON.stringify(WORDS)})`, 20000), (await text()).slice(0, 600));
// Podcast Index still holds a record under the guid, as a `podcast`: with no title (Silvie's Playlist), or with its name.
for (const [what, c] of [['no title', deleted], ['a name', named]]) {
  await go(`/?playlist=${curatedGuid(c)}`);
  t.ok(`a link by guid, to a record with ${what}, says it too`, await until(`document.querySelector('[data-testid="playlist-gone"]')?.innerText.includes(${JSON.stringify(WORDS)})`, 20000), (await text()).slice(0, 600));
}
await go(`/?playlist=${encodeURIComponent(of('hostgone')[0].url)}`);
await until(`performance.getEntriesByType('resource').some((r) => r.name.includes('/api/playlist?') && r.responseEnd > 0)`, 20000);
await new Promise((r) => setTimeout(r, 500));
t.ok('a link to a host that lost everything does not say so', !(await text()).includes(WORDS));
const key = (u) => { const x = new URL(u); return `${x.host}${x.pathname.replace(/\/+$/, '')}${x.search}`; };
const saved = { [key(deleted.url)]: { feedUrl: deleted.url, title: 'My saved list', medium: 'musicl', addedAt: 1700000000123 } };
await js(`localStorage.setItem('bmb:devfavs:guest', ${JSON.stringify(JSON.stringify(saved))}); 1`);
await go('/favorites');
t.ok('the favorite is in the list', await until(`document.body.innerText.includes('My saved list')`, 20000), (await text()).slice(0, 600));
await js(`(() => { const li = [...document.querySelectorAll('li')].find((x) => x.textContent.includes('My saved list')); [...li.querySelectorAll('button, a')].find((b) => b.textContent.includes('My saved list')).click(); return 1; })()`);
t.ok('opened, it says that the owner deleted it', await until(`document.querySelector('[data-testid="playlist-gone"]')?.innerText.includes(${JSON.stringify(WORDS)})`, 20000), (await text()).slice(0, 600));
t.ok('...with no word about the connection', !/check your connection/i.test(await text()));
t.equal('the favorite is kept', JSON.parse(await js(`localStorage.getItem('bmb:devfavs:guest')`)), saved);

media.close();
console.log(t.fails ? `\n${t.fails} of ${t.count} playlist-gone check(s) FAILED.` : `\nAll ${t.count} playlist-gone checks passed.`);
await exit(t.fails ? 1 : 0);

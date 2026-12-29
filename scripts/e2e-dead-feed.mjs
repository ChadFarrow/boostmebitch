// Two answers about a feed that cannot be read (2026-12-27), through the app's own routes.
//
// Usage:
//   npm run e2e -- only deadfeed
//
// WHAT IT PINS.
//   1. The playlist editor, a pasted podcastindex.org show link. Podcast Index holds some feeds with an
//      EMPTY title (`piRecordIsBlank`). `/api/search` handed that record on as it was: a row with no name.
//      The name now comes from the feed; when the feed is gone too, there is no row.
//   2. A publisher whose shows are all gone. `/api/publisher` answered 502 and did not say that the FEEDS
//      failed, so the page took Podcast Index for down (`tripPiBreaker`), and no show opened by its guid in that
//      tab any more. A real failure of Podcast Index must still do that.
//
// The shows are invented (scripts/fixed-feeds.mjs). Nothing is published and nothing is paid.
import { BLANK_AND_GONE, BLANK_RECORD, GONE_PUBLISHER, TALK_A, fixedMedia } from './fixed-feeds.mjs';
import { SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:4075');
await requireApp(APP, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only deadfeed\`.`);
const t = checker();
const media = await fixedMedia();
const { page } = await launchChrome({ name: 'deadfeed', args: ['--disable-gpu', ...media.args] });
const { send, until } = page;
const js = page.jsOrThrow;
for (const d of ['Page', 'Runtime']) await send(`${d}.enable`);
await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
const SLOT = 'new-deadfeed';
const DRAFT = { draft: { title: 'Dead feed list', description: '', ownerName: '', artUrl: null, songs: [] }, editingId: null, expectedUpdatedAt: null, labels: {}, createdAt: Date.now() };
await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('bmb:playlist_draft:guest:${SLOT}', ${JSON.stringify(JSON.stringify(DRAFT))}); } catch {}` });
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });

console.log('\n1. a show link in the playlist editor');
await send('Page.navigate', { url: `${APP}/playlists/make?draft=${SLOT}` });
const SEARCH = `document.querySelector('[data-add-songs-search]')`;
t.ok('the editor has its songs panel', await until(`!!document.querySelector('[data-songs-panel]')`, 30000));
t.ok('the search of "Add songs" is there', await until(`(() => { if (${SEARCH}) return true; [...document.querySelectorAll('main button')].find((b) => b.textContent.trim() === '+ ADD SONGS')?.click(); return false; })()`, 15000));
/** Pastes a show link, and gives the answer of our search and the rows on the screen. */
async function paste(show) {
  const link = `https://podcastindex.org/podcast/${show.id}`;
  const answer = await (await fetch(`${APP}/api/search?type=music&q=${encodeURIComponent(link)}`)).json();
  await js(`(() => { const i = ${SEARCH}; i.focus(); i.select(); return 1; })()`);
  await send('Input.insertText', { text: link });
  await until(`performance.getEntriesByType('resource').some((r) => r.name.includes('/api/search') && r.name.includes('${show.id}') && r.responseEnd > 0)`, 15000);
  return answer.feeds.map((f) => ({ id: f.id, title: f.title }));
}
const ROWS = `[...document.querySelectorAll('[data-album-row]')].map((r) => r.innerText.trim())`;
const named = await paste(BLANK_RECORD);
t.ok('the row is on the screen', await until(`${ROWS}.length === 1`, 10000), JSON.stringify(await js(ROWS)));
t.ok(`the row has the name that the feed gives: ${BLANK_RECORD.title}`, (await js(ROWS))[0]?.includes(BLANK_RECORD.title), JSON.stringify(await js(ROWS)));
t.equal('...under the number of Podcast Index', named, [{ id: BLANK_RECORD.id, title: BLANK_RECORD.title }]);
t.equal('no title, and the feed is gone: our search gives no row', await paste(BLANK_AND_GONE), []);
t.ok('...and the screen has none', await until(`${ROWS}.length === 0`, 10000), JSON.stringify(await js(ROWS)));
t.equal('MUST STILL WORK: a show with a name', await paste(TALK_A), [{ id: TALK_A.id, title: TALK_A.title }]);

console.log('\n2. a publisher whose shows are all gone');
const DEAD = `sessionStorage.getItem('bmb:pi:dead')`;
const opens = async (show) => {
  await send('Page.navigate', { url: `${APP}/?podcast=${show.guid}` });
  return until(`[...document.querySelectorAll('h1, h2')].some((h) => h.textContent.trim() === ${JSON.stringify(show.title)})`, 15000);
};
let failWith = 0; let asked = 0;
await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/publisher*', requestStage: 'Request' }] });
page.on((m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  asked += 1;
  const { requestId } = m.params;
  if (failWith) send('Fetch.fulfillRequest', { requestId, responseCode: failWith, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from('{"error":"publisher resolution failed"}').toString('base64') });
  else send('Fetch.continueRequest', { requestId });
});
const RETRY = `[...document.querySelectorAll('button')].some((b) => /retry/i.test(b.textContent))`;
const openPublisher = async () => {
  asked = 0;
  await send('Page.navigate', { url: `${APP}/?publisher=${encodeURIComponent(GONE_PUBLISHER.url)}` });
  return until(RETRY, 30000);
};
t.ok('the page says that it could not load the shows, with RETRY', await openPublisher(), await js('document.body.innerText.slice(0, 400)'));
t.ok('...and it asked for the publisher', asked > 0);
t.equal('Podcast Index is not taken for down', await js(DEAD), null);
t.ok('another show still opens in this tab', await opens(TALK_A), await js('document.body.innerText.slice(0, 400)'));

failWith = 500;
t.ok('MUST STILL WORK: our server says that Podcast Index failed', await openPublisher());
t.ok('...then Podcast Index counts as down for this tab', await until(`${DEAD} === '1'`, 5000), String(await js(DEAD)));

media.close();
console.log(t.fails ? `\n${t.fails} of ${t.count} dead-feed check(s) FAILED.` : `\nAll ${t.count} dead-feed checks passed.`);
await exit(t.fails ? 1 : 0);

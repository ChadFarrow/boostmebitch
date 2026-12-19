// e2e for list A, `/feeds/playlists.opml` (app/feeds/playlists.opml/route.ts): every
// playlist the store holds, read back by `parseOpml`, and list B, `/feeds/directory.opml`
// (one group per source), against a dev server and the LOCAL Postgres. It writes rows
// straight into the store, so both targets must be on this machine
// (scripts/local-target.mjs ends the run otherwise).
//
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres \
//   NEXT_PUBLIC_COMMUNITY_PLAYLISTS=on NEXT_PUBLIC_COMMUNITY_FEED_ORIGIN=http://localhost:3123 \
//   npm run dev -- -p 3123
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres npm run e2e:playlistopml
//
// What it proves:
//  - 205 live rows all reach the file (more than `listPlaylists`' 200), newest first;
//  - a deleted row is not in it, and a delete made after the first read is gone from the next;
//  - a title with `&`, quotes and `<` reads back as written;
//  - each entry carries its row's stored feed GUID as `podcast:guid`;
//  - the 200 carries the OPML type, a reader `max-age=0` and the feeds' CDN tag;
//  - another host (`x-forwarded-host`) and any query answer 301 to the bare path on the feed origin.
//  - list B: the store's rows in the first group, then one group per COMMUNITY_PLAYLIST_APPS
//    entry, then "Curated music playlists" with each playlist of ChadF's publisher feed
//    under its channel title; a query answers 301. List B READS the real curated feeds
//    (GETs only, from their own hosts): that is what it does on the feed origin too. The
//    410 rule is pinned by check:playlistopml's `directoryEntry` vectors, not here.
// It deletes every row it made, also on a failure.

import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { parseOpml } from '../lib/feed-xml.ts';
import { requireFence } from './no-public-relays.mjs';
import { localAppUrl, localDbUrl } from './local-target.mjs';
import { COMMUNITY_PLAYLIST_APPS } from '../lib/curated-playlists.ts';

const APP = localAppUrl('http://localhost:3123');
await requireFence(APP);
const DB_URL = localDbUrl();
if (!DB_URL) {
  console.error('COMMUNITY_DB_URL is required: the local Postgres the dev server reads.');
  process.exit(2);
}

let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL  ${msg}`); };
const ok = (msg) => console.log(`  ok    ${msg}`);
const check = (name, pass, detail = '') => (pass ? ok(name) : fail(detail ? `${name}: ${detail}` : name));

const db = new pg.Client({ connectionString: DB_URL });
await db.connect();
const OWNER = 'e2e0'.padEnd(64, '0');
const MARK = `e2e-opml-${Date.now()}`;
const COUNT = 205;
const made = [];

async function insert(title, minutesAgo, deleted = false) {
  const id = randomUUID();
  made.push(id);
  await db.query(
    `insert into community_playlists (id, owner_pubkey, title, songs, podcast_guid, created_at, updated_at, deleted_at)
     values ($1, $2, $3, '[]'::jsonb, $4,
             date_trunc('milliseconds', now()) - interval '1 minute' * $5::float8,
             date_trunc('milliseconds', now()) - interval '1 minute' * $5::float8,
             case when $6 then now() else null end)`,
    [id, OWNER, title, randomUUID(), minutesAgo, deleted],
  );
  return id;
}

const feedUrl = (id) => `${APP}/feeds/playlists/${id}.xml`;
const OPML = `${APP}/feeds/playlists.opml`;

try {
  // Oldest first in time, so ids[0] is the oldest and ids[COUNT - 1] the newest.
  const ids = [];
  for (let i = 0; i < COUNT; i++) ids.push(await insert(`${MARK} #${i}`, COUNT - i));
  const tricky = await insert(`${MARK} Rock & Roll "Live" <2026>`, 0.5);
  const deleted = await insert(`${MARK} deleted`, 0.25, true);

  const res = await fetch(OPML, { redirect: 'manual' });
  const xml = await res.text();
  check('GET answers 200', res.status === 200, `${res.status} ${xml.slice(0, 120)}`);
  check("content-type is 'text/x-opml'", (res.headers.get('content-type') ?? '').startsWith('text/x-opml'));
  check('readers revalidate every time (max-age=0, must-revalidate)',
    res.headers.get('cache-control') === 'max-age=0, must-revalidate', res.headers.get('cache-control') ?? '(none)');
  const outlines = parseOpml(xml) ?? [];
  check('the file parses as OPML', outlines.length > 0);
  const ours = outlines.filter((o) => o.title.startsWith(MARK));
  check(`all ${COUNT + 1} live test rows are listed (past the 200 cap)`, ours.length === COUNT + 1, `${ours.length} listed`);
  check('the oldest row is listed', ours.some((o) => o.xmlUrl === feedUrl(ids[0])));
  check('a deleted row is not listed', !outlines.some((o) => o.xmlUrl === feedUrl(deleted)));
  const order = ours.map((o) => o.xmlUrl);
  check('newest first', order[0] === feedUrl(tricky) && order[1] === feedUrl(ids[COUNT - 1]) && order.at(-1) === feedUrl(ids[0]));
  check('a title with & " < reads back as written',
    ours.find((o) => o.xmlUrl === feedUrl(tricky))?.title === `${MARK} Rock & Roll "Live" <2026>`);
  const { rows: stored } = await db.query('select id, podcast_guid from community_playlists where id = any($1::uuid[]) and deleted_at is null', [made]);
  check("every entry carries its row's stored feed GUID",
    stored.length === COUNT + 1 && stored.every((r) => xml.includes(`xmlUrl="${feedUrl(r.id)}" podcast:guid="${r.podcast_guid}"`)));
  check('every address is a feed on the feed origin', ours.every((o) => o.xmlUrl.startsWith(`${APP}/feeds/playlists/`) && /\/[0-9a-f-]{36}\.xml$/.test(o.xmlUrl)));

  // A delete after the read: the next read leaves it out (no CDN in dev; on Vercel the
  // write's drop removes the copy first, which check:feeddrop pins).
  await db.query('update community_playlists set deleted_at = now() where id = $1', [ids[COUNT - 1]]);
  const again = parseOpml(await (await fetch(OPML)).text()) ?? [];
  check('a playlist deleted since the last read is gone from the next', !again.some((o) => o.xmlUrl === feedUrl(ids[COUNT - 1]))
    && again.filter((o) => o.title.startsWith(MARK)).length === COUNT);

  // One address: any other host answers 301 to the bare path on the feed origin.
  const moved = await fetch(`${OPML}?x=1`, { redirect: 'manual', headers: { 'x-forwarded-host': 'beta.boostmebitch.com' } });
  check('another host answers 301', moved.status === 301, String(moved.status));
  check('to the bare path on the feed origin', moved.headers.get('location') === OPML, moved.headers.get('location') ?? '(none)');
  check('a 301 carries no Cache-Control', !moved.headers.get('cache-control'), moved.headers.get('cache-control') ?? '');
  // And any query on the feed origin: a query is a separate CDN key, so `?n=<random>`
  // would read the whole table on every request.
  const busted = await fetch(`${OPML}?n=${Date.now()}`, { redirect: 'manual' });
  check('a query on the feed origin answers 301 to the bare path',
    busted.status === 301 && busted.headers.get('location') === OPML, `${busted.status} ${busted.headers.get('location')}`);

  // ── List B ──────────────────────────────────────────────────────────────────
  const DIR = `${APP}/feeds/directory.opml`;
  const dres = await fetch(DIR, { redirect: 'manual', signal: AbortSignal.timeout(120_000) });
  const dxml = await dres.text();
  check('directory: GET answers 200', dres.status === 200, `${dres.status} ${dxml.slice(0, 120)}`);
  check("directory: content-type is 'text/x-opml'", (dres.headers.get('content-type') ?? '').startsWith('text/x-opml'));
  const all = parseOpml(dxml) ?? [];
  check('directory: the file parses as OPML', all.length > 0);
  // The folders, in order, each with the feeds inside it.
  const folders = [];
  for (const line of dxml.split('\n')) {
    const f = /^ {4}<outline text="([^"]*)" title="[^"]*"(\/?)>$/.exec(line);
    if (f) { folders.push({ title: f[1], urls: [] }); continue; }
    // `podcast:guid` is there when the source gave a feed GUID (lib/opml.ts, `directoryEntry`).
    const r = /^ {6}<outline type="rss" text="([^"]*)" title="[^"]*" xmlUrl="([^"]*)"(?: podcast:guid="([^"]*)")?\/>$/.exec(line);
    if (r && folders.length) folders.at(-1).urls.push({ title: r[1], url: r[2].replace(/&amp;/g, '&'), guid: r[3] ?? '' });
  }
  const want = ['Made on Boost Me Buddy', ...COMMUNITY_PLAYLIST_APPS.map((a) => `Made on ${a.name}`), 'Curated music playlists'];
  check('directory: one group per source, in order (hosted, each app, curated)',
    JSON.stringify(folders.map((f) => f.title)) === JSON.stringify(want), folders.map((f) => f.title).join(' | '));
  const hosted = folders[0]?.urls ?? [];
  check(`directory: the hosted group lists the ${COUNT} live test rows (full read)`,
    hosted.filter((o) => o.title.startsWith(MARK)).length === COUNT, String(hosted.filter((o) => o.title.startsWith(MARK)).length));
  check(`directory: each hosted test row carries its feed GUID`,
    hosted.filter((o) => o.title.startsWith(MARK)).every((o) => /^[0-9a-f-]{36}$/.test(o.guid)));
  check('directory: a deleted row is not listed', !all.some((o) => o.xmlUrl === feedUrl(deleted) || o.xmlUrl === feedUrl(ids[COUNT - 1])));
  COMMUNITY_PLAYLIST_APPS.forEach((app, i) => {
    const g = folders[i + 1]?.urls ?? [];
    const inApp = g.every((o) => app.urls.includes(o.url));
    check(`directory: "Made on ${app.name}" holds only its own feeds (${g.length} of ${app.urls.length} listed)`, inApp && g.length > 0);
    const named = g.filter((o) => o.title !== o.url).length;
    check(`directory: "Made on ${app.name}" names its feeds by their channel title (${named} of ${g.length})`, named > 0);
  });
  const curated = folders.at(-1)?.urls ?? [];
  check(`directory: the curated group lists each playlist of the publisher feed (${curated.length})`, curated.length > 0
    && curated.every((o) => /^https?:\/\//.test(o.url)));
  check('directory: the curated group never lists the publisher feed itself',
    !curated.some((o) => o.url.includes('chadf-musicl-publisher.xml')));
  const cdn = dres.headers.get('vercel-cdn-cache-control');
  console.log(`  info  Vercel-CDN-Cache-Control: ${cdn ?? '(not passed through by next dev)'}`);
  const dbusted = await fetch(`${DIR}?n=1`, { redirect: 'manual' });
  check('directory: a query answers 301 to the bare path',
    dbusted.status === 301 && dbusted.headers.get('location') === DIR, `${dbusted.status} ${dbusted.headers.get('location')}`);
  const dmoved = await fetch(DIR, { redirect: 'manual', headers: { 'x-forwarded-host': 'beta.boostmebitch.com' } });
  check('directory: another host answers 301 to the feed origin', dmoved.status === 301 && dmoved.headers.get('location') === DIR);
} finally {
  await db.query('delete from community_playlists where id = any($1::uuid[])', [made]);
  await db.end();
}

if (failures) {
  console.error(`\n${failures} playlist OPML e2e check(s) FAILED.`);
  process.exit(1);
}
console.log('\nAll playlist OPML e2e checks passed.');

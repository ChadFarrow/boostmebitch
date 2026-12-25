-- Community playlists: the tables behind lib/community/store.ts.
-- Idempotent: safe to run again. Apply with `npm run community:schema`.
create table if not exists community_playlists (
  id uuid primary key,
  owner_pubkey text not null,
  title text not null,
  description text not null default '',
  art_url text,
  songs jsonb not null,
  podcast_guid text not null unique,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  deleted_at timestamptz,
  deleted_by text
);
-- A table made by an earlier version of this file keeps the old default until this runs.
-- Whole milliseconds, so a row inserted by hand survives the JS Date round trip in
-- `updated_at = $n` and can be edited.
alter table community_playlists alter column created_at set default date_trunc('milliseconds', now());
alter table community_playlists alter column updated_at set default date_trunc('milliseconds', now());
-- The maker's name, typed in the maker's NAME box (PlaylistDraft.ownerName); null for none.
-- Apply BEFORE deploying the code that reads it: that code selects this column.
alter table community_playlists add column if not exists owner_name text;
create index if not exists community_playlists_created_idx
  on community_playlists (created_at desc) where deleted_at is null;
create index if not exists community_playlists_owner_idx
  on community_playlists (owner_pubkey);

create table if not exists community_bans (
  pubkey text primary key,
  banned_at timestamptz not null default now(),
  banned_by text not null
);

-- Podcast Index notices (lib/community/pi-notify.ts, docs/feeds.md "Podcast Index").
-- Read only by the notice code and /admin, never by a feed: a deploy without them keeps
-- every feed working and sends no notice until this runs.
-- pi_feed_id: the feed's Podcast Index id, once a lookup found it.
-- pi_notified_at: the last notice (throttle). pi_first_notified_at: the first (the daily caps).
alter table community_playlists add column if not exists pi_feed_id bigint;
alter table community_playlists add column if not exists pi_notified_at timestamptz;
alter table community_playlists add column if not exists pi_first_notified_at timestamptz;
create index if not exists community_playlists_pi_first_idx
  on community_playlists (pi_first_notified_at) where pi_first_notified_at is not null;

-- Podpings (lib/community/pi-notify.ts, docs/feeds.md "The podping"), on their own switch
-- (COMMUNITY_PODPING) since 2026-12-16, so they keep their own state: the Podcast Index
-- notice columns above must not record a podping. Same rules: the throttle and the caps.
-- podping_at: the last podping (throttle). podping_first_at: the first (the daily caps).
-- Read only by the podping code. Without them no podping goes (fail closed).
alter table community_playlists add column if not exists podping_at timestamptz;
alter table community_playlists add column if not exists podping_first_at timestamptz;
create index if not exists community_playlists_podping_first_idx
  on community_playlists (podping_first_at) where podping_first_at is not null;

-- The known-live list (lib/live-feeds.ts, docs/feeds.md "Known live shows").
-- The first check run makes these itself (LIVE_FEEDS_SCHEMA, the same
-- text); this copy is for a manual run. The page reads no row until they exist.
-- The maker's Lightning address, the playlist ZAP tile's hint (lib/community/store.ts,
-- setMakerLn). Not in COLS: without it every feed and SAVE still works.
alter table community_playlists add column if not exists maker_ln text;
create table if not exists live_feeds (
  feed_id bigint primary key,
  url text not null,
  podcast_guid text,
  title text,
  image text,
  source text not null,
  always_on boolean not null default false,
  has_live boolean not null default false,
  has_pending boolean not null default false,
  any_item boolean not null default false,
  read_failures int not null default 0,
  etag text,
  last_modified text,
  checked_at timestamptz,
  read_at timestamptz,
  last_item_at timestamptz,
  first_seen timestamptz not null default now()
);
create table if not exists live_feeds_runs (
  id int primary key,
  last_run timestamptz not null
);
insert into live_feeds_runs (id, last_run) values (1, 'epoch') on conflict (id) do nothing;

-- The admin words on found playlists (lib/community/collect.ts, /admin's Found tab):
-- a yes shows a podping find, a no hides a find of any source. The first word makes
-- this itself (COLLECT_DECISIONS_SCHEMA in lib/community/collect-rules.ts, the same text,
-- pinned by check:collect); this copy is for a manual run.
create table if not exists playlist_collect_decisions (
  feed_url text primary key check (char_length(feed_url) between 1 and 2048),
  decision text not null check (decision in ('yes', 'no')),
  source text not null check (source in ('list', 'pointer', 'podping')),
  title text not null default '',
  found_at timestamptz,
  decided_by text not null,
  decided_at timestamptz not null default now()
);
alter table playlist_collect_decisions add column if not exists feed_guid text
  check (feed_guid is null or char_length(feed_guid) between 1 and 200);
alter table playlist_collect_decisions add column if not exists pointer_address text
  check (pointer_address is null or char_length(pointer_address) between 1 and 600);
alter table playlist_collect_decisions add column if not exists pointer_at bigint;
alter table playlist_collect_decisions add column if not exists pointer_deleted_at bigint;

-- Chad's red X's on /admin: the tags and albums hidden from /demu (lib/demu-hides-store.ts,
-- docs/ui.md "Admin dashboard"). The first X makes this itself (DEMU_HIDES_SCHEMA, the same
-- text, pinned by check:demuadmin); this copy is for a manual run. Until it exists, /demu
-- hides nothing beyond the code rules.
create table if not exists demu_hides (
  kind text not null check (kind in ('tag', 'album')),
  key text not null check (char_length(key) between 1 and 200),
  label text not null default '',
  hidden_by text not null,
  hidden_at timestamptz not null default now(),
  primary key (kind, key)
);

-- Chad's changes to the 24/7 tab of /live (lib/live-stations-store.ts, docs/feeds.md
-- "24-hour stations"). The first save on /admin makes this itself (LIVE_STATIONS_SCHEMA, the
-- same text, pinned by check:livestations); this copy is for a manual run.
create table if not exists live_stations (
  kind text not null check (kind in ('own', 'feed')),
  id text not null check (char_length(id) between 1 and 600),
  body jsonb not null,
  saved_by text not null,
  saved_at timestamptz not null default now(),
  added_at timestamptz not null default now(),
  primary key (kind, id)
);

-- Listener clips (lib/community/clip-store.ts, docs/feeds.md "Clips"). A clip is a REFERENCE:
-- the episode's own feed and item guid, the enclosure it was made against, and a start and an
-- end. No audio is stored. `/clip/<id>` is a permanent public address, so an id is never reused:
-- a delete sets deleted_at and keeps the row.
create table if not exists community_clips (
  id text primary key,
  owner_pubkey text not null,
  owner_name text not null default '',
  feed_guid text not null,
  item_guid text not null,
  feed_id bigint,
  item_id bigint,
  enclosure_url text not null,
  duration_sec numeric(10,2),
  start_sec numeric(10,2) not null,
  end_sec numeric(10,2) not null,
  title text not null default '',
  visibility text not null default 'public',
  snapshot jsonb not null,
  created_at timestamptz not null default date_trunc('milliseconds', now()),
  updated_at timestamptz not null default date_trunc('milliseconds', now()),
  deleted_at timestamptz,
  deleted_by text
);
-- "Hide my name" (Chad, 2026-12-17): public reads blank the name and the owner key
-- (publicClip in lib/community/clip-rules.ts); the row keeps both, so only the owner can still
-- change or delete the clip. Added after the table shipped, so it is an ALTER.
alter table community_clips add column if not exists hide_name boolean not null default false;
create index if not exists community_clips_item_idx
  on community_clips (item_guid, created_at desc) where deleted_at is null and visibility = 'public';
create index if not exists community_clips_feed_idx
  on community_clips (feed_guid, created_at desc) where deleted_at is null and visibility = 'public';
create index if not exists community_clips_owner_idx
  on community_clips (owner_pubkey, created_at desc) where deleted_at is null;

-- The allowed sites for found playlists (/admin, Found playlists): a find on one shows with
-- no yes. Additive: no other table or column changes. The first entry that Chad adds makes
-- it (COLLECT_SITES_SCHEMA in lib/community/collect-rules.ts, the same text).
create table if not exists playlist_collect_sites (
  host text not null check (char_length(host) between 1 and 253),
  path text not null default '' check (char_length(path) <= 512),
  added_by text not null,
  added_at timestamptz not null default now(),
  primary key (host, path)
);

-- What the lists of other sites name, and when each site was read (/admin, Found playlists).
-- Additive. The first check that Chad starts makes it (COLLECT_LISTS_SCHEMA in
-- lib/community/collect-list-rules.ts, the same text).
create table if not exists playlist_collect_lists (
  app text primary key check (char_length(app) between 1 and 100),
  tried_at timestamptz,
  ok_at timestamptz,
  fails integer not null default 0,
  etag text,
  last_modified text,
  listed integer,
  no_feed integer not null default 0,
  finds jsonb not null default '[]'
);

-- The feeds of the found playlists that show, read from their sites at most once an hour.
-- Additive. The first one that shows makes it (FOUND_FEEDS_SCHEMA in
-- lib/community/collect-list-rules.ts, the same text).
create table if not exists playlist_feed_copies (
  url text primary key check (char_length(url) between 1 and 2048),
  tried_at timestamptz,
  ok_at timestamptz,
  fails integer not null default 0,
  status integer,
  final_url text,
  etag text,
  last_modified text,
  body text
);

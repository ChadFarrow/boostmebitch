// SERVER-ONLY. What the dashboard's first page shows (`GET /api/admin/overview`): the
// counts that need Chad, the totals, and which switches are on for this site.
//
// The counts come from the reads the sections already make (`listPlaylists`,
// `adminPiStates`, `listBans`, `adminListClips`), once per opening of the page. Nothing
// here polls: the community database sleeps when nobody asks (docs/feeds.md, #934).
// Each read fails ALONE: its count is null and the page says it could not read it.
//
// A SWITCH IS A NAME AND ON OR OFF. Never a value, and a secret has no row. A row says what
// the site DOES, so one that needs a secret to work (the podping) is OFF without it.
import { COMMUNITY_FEEDS_ON, COMMUNITY_PLAYLISTS_ON } from '@/lib/curated-playlists';
import { CLIPS_ON, CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { NOSTR_PLAYLIST_POINTERS_ON, NOSTR_PLAYLISTS_ON } from '@/lib/nostr-playlists-flag';
import { communityStoreConfigured, listBans, listPlaylists } from '@/lib/community/store';
import { adminPiStates, piNotifyOn } from '@/lib/community/pi-notify';
import { podpingTarget } from '@/lib/community/podping-notify';
import { adminListClips } from '@/lib/community/clip-store';
import { collectAdminList } from '@/lib/community/collect';
import { collectSwitches } from '@/lib/community/collect-rules';
import { adminCollecting } from '@/lib/admin-gate';
import { ircGatewayOk } from '@/lib/irc/shows';
import { STREAM_RECEIPTS_OFFERED } from '@/lib/stream-receipts-flag';
import type { AdminSectionId } from '@/lib/admin-sections';

export interface AdminSwitch {
  /** The setting's name on the host. */
  name: string;
  what: string;
  on: boolean;
}

export interface AdminCount {
  section: AdminSectionId;
  what: string;
  /** Null: the read failed. */
  n: number | null;
  /** True: a number above zero waits for Chad. */
  needsYou: boolean;
}

export interface AdminOverview {
  switches: AdminSwitch[];
  counts: AdminCount[];
}

function switches(): AdminSwitch[] {
  const collect = collectSwitches(process.env);
  return [
    { name: 'NEXT_PUBLIC_COMMUNITY_PLAYLISTS', what: 'Playlist maker and Community playlists', on: COMMUNITY_PLAYLISTS_ON },
    { name: 'COMMUNITY_FEEDS', what: 'Playlist feeds for other apps', on: COMMUNITY_FEEDS_ON },
    { name: 'COMMUNITY_PI_NOTIFY', what: 'Tell Podcast Index about a playlist', on: piNotifyOn() },
    { name: 'COMMUNITY_PODPING', what: 'Send a podping about a playlist', on: podpingTarget() !== null },
    { name: 'NEXT_PUBLIC_NOSTR_PLAYLISTS', what: 'Nostr-only playlists', on: NOSTR_PLAYLISTS_ON },
    { name: 'NEXT_PUBLIC_NOSTR_PLAYLIST_POINTERS', what: 'Playlist pointers on Nostr', on: NOSTR_PLAYLIST_POINTERS_ON },
    { name: 'COMMUNITY_COLLECT_LISTS', what: 'Find playlists in the lists of other sites', on: collect.lists },
    { name: 'COMMUNITY_COLLECT_POINTERS', what: 'Find playlists by Nostr pointers', on: collect.pointers },
    { name: 'COMMUNITY_COLLECT_PODPING', what: 'Find playlists by podpings', on: collect.podping },
    { name: 'NEXT_PUBLIC_CLIPS', what: 'Listener clips', on: CLIPS_ON },
    { name: 'NEXT_PUBLIC_CLIP_EVENTS', what: 'Send clips to Nostr', on: CLIP_EVENTS_ON },
    { name: 'NEXT_PUBLIC_IRC_GATEWAY_URL', what: 'IRC chat on live shows', on: ircGatewayOk(process.env.NEXT_PUBLIC_IRC_GATEWAY_URL) },
    { name: 'NEXT_PUBLIC_STREAM_RECEIPTS', what: 'Streaming receipts on Nostr', on: STREAM_RECEIPTS_OFFERED },
  ];
}

/**
 * The found playlists that wait, or null after `FOUND_WAIT_MS`: a cold search reads every
 * source for up to 40 s, and the overview must not. The search goes on, and the next
 * opening of the page finds its answer.
 */
const FOUND_WAIT_MS = 8_000;
async function foundWaiting(): Promise<number | null> {
  const late = new Promise<null>((done) => { setTimeout(() => done(null), FOUND_WAIT_MS).unref?.(); });
  const list = collectAdminList();
  list.catch(() => {});
  const got = await Promise.race([list, late]);
  return got && got.finds.filter((f) => f.state === 'pending' || f.state === 'contested').length;
}

/** One read's count, or null when it failed. */
async function count(label: string, read: () => Promise<number | null>): Promise<number | null> {
  try {
    return await read();
  } catch (e) {
    console.warn(`[admin] overview: ${label} failed:`, e instanceof Error ? e.message : String(e));
    return null;
  }
}

export async function adminOverview(): Promise<AdminOverview> {
  const store = communityStoreConfigured();
  const counts: Promise<AdminCount>[] = [];
  const add = (section: AdminSectionId, what: string, needsYou: boolean, read: () => Promise<number | null>) =>
    counts.push(count(what, read).then((n) => ({ section, what, n, needsYou })));
  if (adminCollecting()) add('found', 'found playlists that wait for a yes', true, foundWaiting);
  if (COMMUNITY_PLAYLISTS_ON && store) {
    add('not-in-pi', 'playlists not in Podcast Index', true, async () => (await adminPiStates(200))?.filter((s) => !s.piFeedId).length ?? null);
    add('playlists', 'playlists made here', false, async () => (await listPlaylists({ limit: 200 })).length);
    add('banned', 'banned makers', false, async () => (await listBans()).length);
  }
  if (CLIPS_ON && store) add('clips', 'listener clips', false, async () => (await adminListClips()).length);
  return { switches: switches(), counts: await Promise.all(counts) };
}

'use client';

// "Keep my place on my other devices" (alpha only): the part between the player and the note.
// The rules are in lib/now-sync.ts, the note and the signer in lib/nostr/now-playing.ts, the
// design in docs/nostr.md, "Now playing on another device".
//
// Two things happen here, one after the other and never at the same time (`inLine`):
// - `noteHeard` writes what somebody LISTENED to, and sends it when it is time.
// - `look` reads the note, at the start and when the app comes to the front, and puts a newer
//   item in the player, PAUSED. It never starts sound and never touches a player that plays.
//
// Taking an item over is not listening: it sends nothing, and the payment code sees what it
// sees after a reload, an item that waits for ▶.

import type { Place } from '@/components/player/use-resume-position';
import { IS_ALPHA } from './beta';
import { useApp } from './store';
import { storage, subscribeNostrSettings } from './storage';
import { canResume, deliberateSeekAt, savedEntry, takePosition } from './resume-position';
import { loadEpisodeFromFeed, resolvePodcastByGuid } from './podcast-meta';
import { epKey, favoriteIdsFor, isMomentLink, isPlayableRow, playsAsTracks } from './util';
import {
  HEARD_MIN_SEC, TAIL_SEC, decide, heardNow, maySend, sendDue, startOf, worthOpening, type Heard,
} from './now-sync';
import { nowSyncOn, openNowPlaying, readNowPlaying, sendNowPlaying, strike } from './nostr/now-playing';
import { signerIsThere, signerReady, SignerQuietError } from './nostr/quiet-signer';
import type { Episode, Podcast } from './types';

const nowSec = () => Math.floor(Date.now() / 1000);
type Item = { episode: Episode; podcast: Podcast };

/** Seconds of real playback of the item `key`: the place moved while it played. */
let played = { key: '', sec: 0 };
/** Counts each time the person did something with the player. */
let touches = 0;
/** The last try to send, unix seconds. */
let lastTry = 0;
/** The signer did not answer the last request: playback alone waits longer (`REST_SEC`). */
let resting = false;
/** When it last failed, unix seconds. One pause can ask for two sends 1.5 s apart (the
 *  element's own pause, then the store's): the second is no second question. */
let failedAt = 0;
const justFailed = () => Math.abs(nowSec() - failedAt) < 5;
/** A relay answered since the app came to the front: only then may a note be replaced. */
let hasRead = false;
/** The date of the newest event seen, by account: a send must be later. */
let seen: { npub: string; date: number } | null = null;

const dateSeen = (npub: string) => Math.max(seen?.npub === npub ? seen.date : 0, storage.nowCopy.get(npub)?.created_at ?? 0);

let line: Promise<void> = Promise.resolve();
const inLine = (job: () => Promise<void>) => {
  line = line.then(job).catch((e: unknown) => { console.warn('[now-sync]', (e as Error)?.message ?? e); });
};

/** The ids the note may name, or blanks: a live show, an item with no ids, and a feed opened
 *  by its own address (a negative id), which can be private. */
function idsOf({ episode, podcast }: Item): { feed: string; item: string } {
  const ids = episode.liveStatus ? null : favoriteIdsFor(episode, podcast);
  const byAddress = episode.feedId < 0 || (!!ids?.containerIsParent && (podcast.id < 0 || !!podcast.isPreview));
  return ids && !byAddress ? { feed: ids.feedGuid, item: ids.itemGuid } : { feed: '', item: '' };
}

/** From `useResumePosition`, after each write of the place. */
export function noteHeard({ item, t, duration, ended, listening, stopped }: Place): void {
  if (!IS_ALPHA || !listening) return;
  const key = epKey(item.episode);
  if (played.key !== key || played.sec < HEARD_MIN_SEC || useApp.getState().heardForeign === key) return;
  const npub = storage.npub.get();
  const d = Number.isFinite(duration) && duration > 0 ? duration : item.episode.duration || 0;
  // For an episode, what this device itself would come back to: the rewind guard has refused
  // the place of an element that lost its sound and began again.
  const saved = canResume(item.episode, item.podcast);
  const place = saved ? savedEntry(item.episode, item.podcast)?.t ?? 0 : t;
  storage.heard.set({
    ...idsOf(item), t: place, d, by: npub,
    at: heardNow(nowSec(), npub ? dateSeen(npub) : 0),
    ...(ended || (saved && d > 0 && d - t <= TAIL_SEC) ? { end: true } : {}),
  });
  if (npub && nowSyncOn(npub)) {
    // At once: after a pause on the lock screen the page may have only this moment.
    if (due(npub, stopped)) inLine(() => send(npub, stopped, false));
  }
}

function due(npub: string, stopped: boolean): boolean {
  const mine = storage.heard.get();
  return !!mine?.item && mine.by === npub && sendDue({
    stopped, mine, last: storage.nowCopy.get(npub), now: nowSec(), lastTry, resting,
  });
}

/** `late`: a send that failed before, from `look`, which has just read every relay. */
async function send(npub: string, stopped: boolean, late: boolean, relays?: string[]): Promise<void> {
  const { identity } = useApp.getState();
  if (identity?.npub !== npub || !nowSyncOn(npub) || justFailed() || (!late && !due(npub, stopped))) return;
  lastTry = nowSec();
  // A remote signer that is not connected yet, or not at all, was not asked: no strike.
  if (!(await signerReady())) return;
  let to = relays;
  if (!hasRead) {
    const r = await readNowPlaying(identity, true);
    if (!r.ok) return;
    hasRead = true;
    to = r.relays;
    if (r.event && r.event.created_at > dateSeen(npub)) seen = { npub, date: r.event.created_at };
  }
  const mine = storage.heard.get();
  if (!mine?.item || mine.by !== npub || !nowSyncOn(npub)) return;
  // Another device was newer than this listening: `look` decides, or the next seconds do.
  const after = dateSeen(npub);
  if (!maySend(mine.at, after, nowSec())) return;
  // Only what Podcast Index knows by this guid: any other feed can be a private one.
  if (!((await resolvePodcastByGuid(mine.feed))?.id ?? 0)) return;
  try {
    await sendNowPlaying(identity, mine, after, to);
    resting = false;
  } catch (e) {
    await failed(npub, e);
  }
  // Paused, or moved on, while the signer was busy.
  if (!justFailed() && !useApp.getState().isPlaying && due(npub, true) && storage.heard.get()!.at > mine.at) inLine(() => send(npub, true, false));
}

/** A refusal or a silence counts against the signer only when the network is there, and the
 *  signer too: one that is out of reach shows its person nothing. */
async function failed(npub: string, e: unknown): Promise<void> {
  hasRead = false;
  if (!(e instanceof SignerQuietError)) throw e;
  resting = true;
  failedAt = nowSec();
  const { identity } = useApp.getState();
  if (e.slept || identity?.npub !== npub) return;
  if ((await readNowPlaying(identity, false)).ok && (await signerIsThere())) strike(npub);
  failedAt = nowSec();
}

/** What the person had done with the player when a read began: `touches`, and the time, for
 *  a move of the playhead. Someone who did more since then keeps what is on the screen. */
interface Since { touches: number; at: number }

/** Is there something newer on another device? */
async function look(since: Since, tries = 0): Promise<void> {
  const { identity, isPlaying } = useApp.getState();
  if (!identity || !nowSyncOn(identity.npub) || isPlaying) return;
  const { npub } = identity;
  hasRead = false;
  for (const all of [false, true]) {
    const r = await readNowPlaying(identity, all);
    if (!nowSyncOn(npub)) return;
    if (!r.ok) {
      // On a phone the radio is late, not broken.
      if (tries < 2) setTimeout(() => inLine(() => look(since, tries + 1)), tries ? 15_000 : 4_000);
      return;
    }
    hasRead = true;
    const here = storage.heard.get();
    const known = storage.nowCopy.get(npub);
    let there: Heard | null = known;
    if (r.event && r.event.id !== known?.id && r.event.created_at >= (known?.created_at ?? 0)) {
      seen = { npub, date: Math.max(r.event.created_at, dateSeen(npub)) };
      if (worthOpening(r.event.created_at, here, npub, nowSec())) {
        try { there = await openNowPlaying(identity, r.event); } catch (e) { return failed(npub, e); }
        if (!there) return;
      } else {
        // Older than what was heard here, or from a wrong clock: its date says enough.
        there = { feed: '', item: '', t: 0, d: 0, at: r.event.created_at };
      }
    }
    if (!nowSyncOn(npub) || useApp.getState().isPlaying) return;
    const what = decide(storage.heard.get(), npub, there, nowSec());
    if (what === 'take') return take(npub, there!, since);
    if (what === 'keep') return;
    if (all) return send(npub, true, true, r.relays);
  }
}

/** Put `h` in the player, or only its place when the item is there already. */
async function take(npub: string, h: Heard, since: Since): Promise<void> {
  const free = () => {
    const s = useApp.getState();
    return !s.isPlaying && !s.clip && touches === since.touches && deliberateSeekAt() <= since.at && nowSyncOn(npub)
      // Not under an open window: a boost, say, that names the item on the screen. The
      // full-screen player is no such window, it IS the player.
      && !document.querySelector('[role="dialog"][aria-modal="true"]:not([data-fullscreen-player])')
      // Except beside a live show: its chat can hold a message that is not sent yet.
      && !(s.playerExpanded && s.current?.episode.liveStatus);
  };
  if (!free()) return;
  const now = useApp.getState();
  const at = now.current && idsOf(now.current);
  if (now.current && at?.item === h.item && at.feed === h.feed) {
    const { episode, podcast } = now.current;
    const t = startOf(h, playsAsTracks(podcast));
    takePosition(episode, podcast, t, h.d);
    if (Math.abs(now.positionSec - t) >= 2) now.requestSeek(t);
  } else if (!h.end) {
    // The two guids only. Title, art, address and payee come from the feed, now.
    const show = await resolvePodcastByGuid(h.feed);
    const loaded = show && show.id > 0 ? await loadEpisodeFromFeed(show.id, h.item) : null;
    const episode = loaded?.episode;
    // Not found, or no answer: this device keeps its own item, and asks again next time.
    if (!loaded || !episode || !isPlayableRow(episode) || episode.liveStatus || !free()) return;
    takePosition(episode, loaded.podcast, startOf(h, playsAsTracks(loaded.podcast)), h.d);
    now.revealTaken({ episode, podcast: loaded.podcast });
    storage.liveLast.clear();
  }
  // What was heard here before says nothing about a ▶ that comes now.
  played = { key: '', sec: 0 };
  // Its time, not ours: this device has heard nothing, so it has nothing to send.
  storage.heard.set({ feed: h.feed, item: h.item, t: h.t, d: h.d, at: h.at, by: npub, ...(h.end ? { end: true } : {}) });
}

/** Mounted once, by `<Player>`. Nothing at all outside alpha. */
export function startNowSync(loadSearch: string): (() => void) | undefined {
  if (!IS_ALPHA) return;
  let lookedAt = 0;
  const lookAgain = (n = touches) => {
    lookedAt = Date.now();
    const since = { touches: n, at: lookedAt };
    inLine(() => look(since));
  };
  const unsubscribe = useApp.subscribe((s, prev) => {
    const key = s.current ? epKey(s.current.episode) : '';
    const before = prev.current ? epKey(prev.current.episode) : '';
    if ((before && key !== before) || (s.isPlaying && !prev.isPlaying) || s.seekReq !== prev.seekReq) touches += 1;
    if (key && key !== before && s.heardForeign && s.heardForeign !== key) useApp.setState({ heardForeign: null });
    if (key && key === before && s.isPlaying) {
      if (played.key !== key) played = { key, sec: 0 };
      const step = s.positionSec - prev.positionSec;
      if (step > 0 && step < 12) played.sec += step;
    }
    // Signed in: at the start, or now. What was done with the player since the load counts,
    // and so does a link to a moment, which is a choice too.
    if (s.identity && s.identity.npub !== prev.identity?.npub) lookAgain(isMomentLink(loadSearch) ? -1 : prev.identity ? touches : 0);
  });
  const front = () => {
    if (document.visibilityState === 'visible' && Date.now() - lookedAt > 5_000) lookAgain();
  };
  // The switch came on: read, and tell what this device has.
  const isOn = () => { const n = storage.npub.get(); return !!n && nowSyncOn(n); };
  let on = isOn();
  const stopSettings = subscribeNostrSettings(() => {
    const now = isOn();
    if (now && !on) lookAgain();
    on = now;
  });
  if (useApp.getState().identity) lookAgain(isMomentLink(loadSearch) ? -1 : 0);
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [on_, name] of events) on_.addEventListener(name, front);
  return () => {
    unsubscribe();
    stopSettings();
    for (const [on_, name] of events) on_.removeEventListener(name, front);
  };
}

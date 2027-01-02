'use client';

// "Keep my place on my other devices" (alpha only): the part between the player and the note.
// The rules are in lib/now-sync.ts, the note and the signer in lib/nostr/now-playing.ts, the
// design in docs/nostr.md, "Now playing on another device".
//
// Two things happen here, one after the other and never at the same time (`inLine`):
// - `noteHeard` writes what somebody LISTENED to, and sends it when it is time.
// - `look` reads the note, at the start and when the app comes to the front, and ASKS about a
//   newer item (`offer`, which components/other-device-card.tsx opens in a pop-up). It changes nothing in
//   the player, on the disk but for the note's own copy, or on Nostr.
//
// Only the person's tap moves something: `pickUp` puts the item in the player and plays it, as
// ▶ does, and `keepMine` remembers the answer. The item is read from its feed BEFORE the pop-up
// opens, so the play is in the tap's own task, which an iPhone asks for.

import { flushSync } from 'react-dom';
import type { Place } from '@/components/player/use-resume-position';
import { PLACE_SYNC } from './beta';
import { useApp } from './store';
import { storage, subscribeNostrSettings, type NowCopy } from './storage';
import { logPlayback } from './playback-log';
import { createObservable } from './pubsub';
import { canResume, deliberateSeekAt, savedEntry, takePosition } from './resume-position';
import { loadEpisodeFromFeed, resolvePodcastByGuid } from './podcast-meta';
import { epKey, isMomentLink, isPlayableRow, playsAsTracks, syncPairOf } from './util';
import {
  HEARD_MIN_SEC, TAIL_SEC, decide, heardNow, maySend, sendDue, startOf, worthAsking, worthOpening,
} from './now-sync';
import { nowSyncOn, openNowPlaying, readNowPlaying, repairNowPlaying, sendNowPlaying, strike } from './nostr/now-playing';
import { checkSignerLink } from './nostr/auth';
import { bunkerRefusal } from './nostr/bunker';
import { getActiveBunker } from './nostr/signer';
import { signerIsThere, signerKind, signerReady, SignerQuietError } from './nostr/quiet-signer';
import type { Episode, Podcast } from './types';

const nowSec = () => Math.floor(Date.now() / 1000);
type Item = { episode: Episode; podcast: Podcast };

/** What the pop-up asks about: the item of another device, as its feed has it now. */
export interface Offer { npub: string; note: NowCopy; item: Item; /** Where it goes on, in seconds. */ t: number; since: Since }
let offer: Offer | null = null;
/** The offer that the person has seen: only that one can get a no. */
let opened: Offer | null = null;
const offers = createObservable();
const setOffer = (o: Offer | null) => { if (o !== offer) { offer = o; offers.notify(); } };
export const currentOffer = () => offer;
export const subscribeOffer = offers.subscribe;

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

/** The ids the note may name, or blanks (`syncPairOf`). */
function idsOf(item: Item): { feed: string; item: string } {
  const pair = syncPairOf(item);
  return { feed: pair?.feedGuid ?? '', item: pair?.itemGuid ?? '' };
}

/** From `useResumePosition`, after each write of the place. */
export function noteHeard({ item, t, duration, ended, listening, stopped }: Place): void {
  if (!PLACE_SYNC || !listening) return;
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
  const link = getActiveBunker();
  try {
    await sendNowPlaying(identity, mine, after, to);
    resting = false;
  } catch (e) {
    await failed(npub, e, link);
  }
  // Paused, or moved on, while the signer was busy.
  if (!justFailed() && !useApp.getState().isPlaying && due(npub, true) && storage.heard.get()!.at > mine.at) inLine(() => send(npub, true, false));
}

/** A refusal or a silence counts against the signer only when the network is there, and the
 *  signer too: one that is out of reach shows its person nothing. Nor when `link`, which carried
 *  the request, was replaced meanwhile: that one never arrived. True when it counted. */
async function failed(npub: string, e: unknown, link: unknown): Promise<boolean> {
  hasRead = false;
  if (!(e instanceof SignerQuietError)) throw e;
  resting = true;
  failedAt = nowSec();
  const { identity } = useApp.getState();
  if (e.slept || identity?.npub !== npub) return false;
  const counts = (await readNowPlaying(identity, false)).ok && (await signerIsThere()) && getActiveBunker() === link;
  if (counts) strike(npub);
  failedAt = nowSec();
  return counts;
}

/** What the person had done with the player when a read began: `touches`, and the time, for
 *  a move of the playhead. Someone who did more since then keeps what is on the screen. */
interface Since { touches: number; at: number }

/** Is there something newer on another device? One look for each return to the app. It tries again
 *  only while a relay or the link to the signer is not there, never after a no. */
async function look(since: Since, tries = 0): Promise<void> {
  const { identity, isPlaying } = useApp.getState();
  if (!identity || !nowSyncOn(identity.npub) || isPlaying) return;
  const { npub } = identity;
  // On a phone the radio is late, not broken.
  const again = (why: string) => {
    if (tries >= 2) return;
    logPlayback('sync.again', { why });
    setTimeout(() => inLine(() => look(since, tries + 1)), tries ? 15_000 : 4_000);
  };
  hasRead = false;
  for (const all of [false, true]) {
    const r = await readNowPlaying(identity, all);
    if (!nowSyncOn(npub)) return;
    if (!r.ok) {
      again('relays');
      return;
    }
    hasRead = true;
    const here = storage.heard.get();
    const known = storage.nowCopy.get(npub);
    let there: NowCopy | null = known;
    if (r.event && r.event.id !== known?.id && r.event.created_at >= (known?.created_at ?? 0)) {
      seen = { npub, date: Math.max(r.event.created_at, dateSeen(npub)) };
      if (worthOpening(r.event.created_at, here, npub, nowSec())) {
        // A phone that was locked lost its link to a remote signer. The app builds it again at the
        // same moment, and a request before that is ready has no way back (Chad, 2027-01-02).
        // Never built from a page that nobody sees, and never after a no (`startBunkerRevive`).
        if (signerKind() === 'bunker') {
          if (bunkerRefusal() !== null) return;
          if (document.visibilityState !== 'visible' || !(await signerReady())) return again('link');
          const { kind } = await checkSignerLink({ join: true });
          if (kind === 'unreachable') return again('link');
          if (kind !== 'ok' || !nowSyncOn(npub) || useApp.getState().isPlaying) return;
        }
        const link = getActiveBunker();
        try { there = await openNowPlaying(identity, r.event); } catch (e) {
          // It counted: the signer is there and did not answer by itself, so it is not asked again.
          if (!(await failed(npub, e, link))) again('signer');
          return;
        }
        if (!there) return;
      } else {
        // Older than what was heard here, or from a wrong clock: its date says enough.
        there = { feed: '', item: '', t: 0, d: 0, at: r.event.created_at, id: r.event.id, created_at: r.event.created_at };
      }
    }
    if (!nowSyncOn(npub) || useApp.getState().isPlaying) return;
    const what = decide(storage.heard.get(), npub, there, nowSec());
    // Before an answer nothing goes out, also no copy for a relay that is behind.
    if (what === 'take' && !there!.kept) return ask(npub, there!, since);
    setOffer(null);
    if (what !== 'send') { repairNowPlaying(npub, r); return; }
    if (all) return send(npub, true, true, r.relays);
  }
}

/** Nobody plays anything, and nobody did something with the player since the read began. */
function untouched(npub: string, since: Since): boolean {
  const s = useApp.getState();
  return !s.isPlaying && !s.clip && touches === since.touches && deliberateSeekAt() <= since.at && nowSyncOn(npub);
}

/** The pop-up is about to open, perhaps long after the offer was made: it waits for a quiet
 *  moment and a closed window. False when the person has gone on with something else. */
export function openOffer(): boolean {
  if (offer && !untouched(offer.npub, offer.since)) setOffer(null);
  opened = offer;
  return !!offer;
}

/** Ask about `h`, when there is something to choose and nobody is busy with the player. */
async function ask(npub: string, h: NowCopy, since: Since): Promise<void> {
  const free = () => untouched(npub, since);
  if (offer?.note.id === h.id || !free()) return;
  const held = heldNow();
  let item = held && held.item === h.item && held.feed === h.feed ? useApp.getState().current : null;
  if (!item && !h.end) {
    // The two guids only. Title, art, address and payee come from the feed, now.
    const show = await resolvePodcastByGuid(h.feed);
    const loaded = show && show.id > 0 ? await loadEpisodeFromFeed(show.id, h.item) : null;
    if (loaded?.episode && isPlayableRow(loaded.episode) && !loaded.episode.liveStatus) item = { episode: loaded.episode, podcast: loaded.podcast };
  }
  const song = !!item && playsAsTracks(item.podcast);
  // Not found, or no answer: this device keeps its own item, and looks again next time.
  // A stream that keeps no place begins at its start, and the pop-up names no place.
  const here = heldNow();
  const t = item && (canResume(item.episode, item.podcast) || (here?.item === h.item && here.feed === h.feed)) ? startOf(h, song) : 0;
  setOffer(item && free() && worthAsking(h, here, song) ? { npub, note: h, item, t, since } : null);
}

/** The item in the player, by the ids of the note, and its place. */
function heldNow() {
  const { current, positionSec } = useApp.getState();
  return current ? { ...idsOf(current), t: positionSec } : null;
}

/** The yes: the item of the offer in the player, at its place, and it plays. In the tap's own
 *  task, with no wait before the play. */
export function pickUp(): void {
  const o = offer;
  setOffer(null);
  const app = useApp.getState();
  if (!o || app.isPlaying || !nowSyncOn(o.npub)) return;
  const { note: h, item, t } = o;
  const held = heldNow();
  takePosition(item.episode, item.podcast, t, h.d);
  // Rendered before the play: an iPhone can lose a seek of an element that stands still, so the
  // jump waits for the ▶ below, and the element is silent until it is done (player/start-seek.ts).
  if (held?.item === h.item && held.feed === h.feed) flushSync(() => app.requestSeek(t, true));
  else {
    app.revealTaken(item);
    storage.liveLast.clear();
  }
  // What was heard here before says nothing about the ▶ that comes now.
  played = { key: '', sec: 0 };
  // Its time, not ours: this device has heard nothing yet, so it has nothing to send.
  storage.heard.set({ feed: h.feed, item: h.item, t: h.t, d: h.d, at: h.at, by: o.npub });
  app.setPlaying(true);
}

/** The no: this device keeps its item and its place, and this note is not asked about again. */
export function keepMine(): void {
  const o = offer;
  setOffer(null);
  if (o && nowSyncOn(o.npub)) storage.nowCopy.set(o.npub, { ...o.note, kept: true });
}

/** Mounted once, by `<Player>`. Nothing at all off the list of `PLACE_SYNC`. */
export function startNowSync(loadSearch: string): (() => void) | undefined {
  if (!PLACE_SYNC) return;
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
    // ▶ (the lock screen's, under the pop-up), or another item, is an answer too. Before it opened
    // it is no answer, only a person who is busy. Signed out, nobody is asked any more.
    if (offer && s.identity?.npub !== offer.npub) setOffer(null);
    else if (offer && ((s.isPlaying && !prev.isPlaying) || (key && before && key !== before))) { if (opened === offer) keepMine(); else setOffer(null); }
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
    if (!now) setOffer(null);
    on = now;
  });
  if (useApp.getState().identity) lookAgain(isMomentLink(loadSearch) ? -1 : 0);
  const events = [[document, 'visibilitychange'], [window, 'pageshow'], [window, 'focus'], [window, 'online']] as const;
  for (const [on_, name] of events) on_.addEventListener(name, front);
  return () => {
    unsubscribe();
    stopSettings();
    setOffer(null);
    for (const [on_, name] of events) on_.removeEventListener(name, front);
  };
}

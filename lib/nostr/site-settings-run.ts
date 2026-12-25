'use client';

// The settings of ONE SITE (alpha today) on every device of one account: the part between the
// controls, the disk and the note. The rules are in site-settings.ts, the note and the signer
// in site-settings-note.ts, the design in docs/nostr.md, "The settings of a site".
//
// - `onWrite` hears of each setting that is written on this device (`watchSettingWrites`) and
//   keeps the change, with its time, in `storage.siteSettings`. That is all it does by itself.
// - `look` reads the note, joins it with what is here, and sends when a change waits. One at a
//   time (`inLine`), and it asks the signer nothing when nothing is new.
// - `apply` writes what the join says into the settings of this device.
//
// WHAT ARRIVES NEVER ACTS: no sound starts, no speed changes under a playing item, no payment is
// made or tried again. The amounts of streaming wait until nothing plays, and streaming on or
// off is no field at all.

import { SETTINGS_SITE } from '../beta';
import { createObservable } from '../pubsub';
import { PLAYBACK_RATES } from '../util';
import { DEFAULT_STREAM_AMOUNT_PER_TRACK, DEFAULT_STREAM_RATE_PER_MIN, STREAM_AMOUNT_MAX_SATS, STREAM_AMOUNT_MIN_SATS, STREAM_RATE_MAX_PER_MIN } from '../v4v/stream-ledger';
import { quietly, storage, watchSettingWrites, type FavView, type RailPref, type ShareNostrAs, type StreamMode, type ThemeMode } from '../storage';
import { resolvePlaybackRate, useApp } from '../store';
import { streamingStatus } from '../v4v/streaming';
import { applyTheme } from '../theme';
import { createScheduledPublish } from './debounced-publish';
import { nowSyncState, setNowSync } from './now-playing';
import { SignStoppedError } from './publish';
import { supersedes } from './read-trust';
import {
  begin, changed, fieldFinder, fieldsOf, freshRecord, join, meet, same, sentRecord, valueOf,
  type Differs, type Doc, type Here, type Limits, type Value,
} from './site-settings';
import { keepSignerFact, openSiteNote, readSiteNote, sendSiteNote, siteOn, siteQuiet, siteSigner, siteSignerUntested, siteStrike, testSiteSigner } from './site-settings-note';
import type { StreamName } from '../v4v/stream-ledger';
import type { NostrIdentity } from './auth';

/** The least amount a boost surface opens with (`MIN_BOOST_SATS`; `check:sitesettings` holds them equal). */
const BOOST_MIN = 100;
export const LIMITS: Limits = {
  rates: PLAYBACK_RATES, rateMax: STREAM_RATE_MAX_PER_MIN, rateDflt: DEFAULT_STREAM_RATE_PER_MIN,
  amountMin: STREAM_AMOUNT_MIN_SATS, amountMax: STREAM_AMOUNT_MAX_SATS, amountDflt: DEFAULT_STREAM_AMOUNT_PER_TRACK, boostMin: BOOST_MIN,
};
const FIELDS = fieldsOf(LIMITS);
const find = fieldFinder(LIMITS);

/** All changes of one sitting go out together, this long after the last one. */
const SEND_AFTER_MS = 6_000;
/** After a send, one read more: another device can have sent at the same moment. */
const CONFIRM_MS = 5_000;
const READ_AGAIN_MS = [3_000, 12_000];
/** A return to the app reads again after this long. */
const FRONT_MS = 5_000;

// --- what the screens show -------------------------------------------------------------------
export interface SiteState {
  busy: boolean;
  /** Why the last look did not end well, for the lines on "Nostr settings". */
  trouble: 'relays' | 'signer' | 'newer' | null;
  /** The first meeting waits for the person. `open`: the window is on the screen. */
  question: { differs: Differs[]; open: boolean } | null;
  /** Counts what another device changed here: the settings screen draws again. */
  applied: number;
}
const IDLE: SiteState = { busy: false, trouble: null, question: null, applied: 0 };
let state = IDLE;
const stateChanged = createObservable();
export const subscribeSite = stateChanged.subscribe;
export const siteState = (): SiteState => state;
export const siteStateOnServer = (): SiteState => IDLE;
const say = (s: Partial<SiteState>) => { state = { ...state, ...s }; stateChanged.notify(); };

// --- the settings of this device, by name ----------------------------------------------------
const view = (v: FavView) => `${v.sort}/${v.split}/${v.tab}`;
function read(name: string, npub: string): Value {
  const show = /^(speed|order):(.+)$/.exec(name);
  if (show) return show[1] === 'speed' ? storage.playbackRate.getShow(show[2]) : storage.episodeOrder.getShow(show[2]);
  switch (name) {
    case 'theme': return storage.theme.get();
    case 'speed': return storage.playbackRate.get();
    case 'boost': case 'boostAll': case 'zap': return storage.amountDefault.get(name);
    case 'from': return storage.senderName.get(npub)?.trim() || null;
    case 'rail': return storage.railPref.get();
    case 'streamRate': return storage.streaming.getRemembered();
    case 'streamAmount': return storage.streaming.getAmountRemembered();
    case 'streamUnit': return storage.streaming.getMode();
    case 'postBoosts': return storage.shareNostr.get();
    case 'postAs': return storage.shareNostrAs.get();
    case 'streamName': return storage.streamName.get();
    case 'sendPlaylists': return storage.nostrSend.get('playlists', npub);
    case 'sendClips': return storage.nostrSend.get('clips', npub);
    case 'hideSpam': return !storage.spamFold.get();
    case 'newCount': return !storage.newBadgeOff.get();
    case 'favView': return view(storage.favView.get());
    case 'place': return nowSyncState(npub) === 'on';
    default: return null;
  }
}

/** Only values that passed the field's own test (`valueOf`), through the setters of the screens. */
function write(name: string, v: Value, npub: string): void {
  const show = /^(speed|order):(.+)$/.exec(name);
  if (show) {
    if (show[1] === 'order') storage.episodeOrder.setShow(show[2], v === 'oldest');
    else if (v === null) storage.playbackRate.clearShow(show[2]);
    else storage.playbackRate.setShow(show[2], v as number);
    return;
  }
  switch (name) {
    case 'theme': storage.theme.set(v as ThemeMode); applyTheme(v as ThemeMode); break;
    case 'speed': storage.playbackRate.set(v as number); break;
    case 'boost': case 'boostAll': case 'zap':
      if (v === null) storage.amountDefault.clear(name); else storage.amountDefault.set(name, v as number);
      break;
    case 'from': storage.senderName.set(npub, v as string); break;
    case 'rail': storage.railPref.set(v as RailPref); break;
    case 'streamRate': storage.streaming.setRate(v as number); break;
    case 'streamAmount': storage.streaming.setAmount(v as number); break;
    case 'streamUnit': storage.streaming.setMode(v as StreamMode); break;
    case 'postBoosts': storage.shareNostr.set(v as boolean); break;
    case 'postAs': storage.shareNostrAs.set(v as ShareNostrAs); break;
    case 'streamName': storage.streamName.set(v as StreamName); break;
    case 'sendPlaylists': storage.nostrSend.set('playlists', npub, v as boolean); break;
    case 'sendClips': storage.nostrSend.set('clips', npub, v as boolean); break;
    case 'hideSpam': useApp.getState().setHideSpam(v as boolean); break;
    case 'newCount': useApp.getState().setNewBadge(v as boolean); break;
    case 'favView': {
      const [sort, split, tab] = (v as string).split('/');
      storage.favView.set({ sort, split, tab } as FavView);
      break;
    }
    case 'place': keepSignerFact(npub); setNowSync(npub, v as boolean); break;
  }
}

/**
 * What the streaming engine pays by, and from which wallet. A change of it is also a sign for that engine: it settles
 * what a loaded item owes, and tries a failed payment again. Both must come from a press on
 * THIS device, so a value from another one waits while the engine has an item or gave one up.
 * At the next load it goes in before the engine starts. Until then the screens show the old
 * number, which is the one that is paid.
 */
const STREAMING = new Set(['streamRate', 'streamAmount', 'streamUnit', 'streamName', 'rail']);
const engineBusy = () => { const { active, stopped } = streamingStatus(); return active || stopped || useApp.getState().isPlaying; };
/** On only with a signer that answers by itself, and not again after it stopped here. */
const placeMayStart = (npub: string) => siteQuiet(npub) && nowSyncState(npub) === 'off';

/** The values that this page knows, so a write of the same value is no change. */
let last: { npub: string; values: Map<string, Value> } | null = null;
const names = (doc: Doc) => [...new Set([
  ...Object.keys(FIELDS), ...Object.keys(doc).filter((n) => find(n)),
  ...storage.perShowKeys().speed.map((k) => `speed:${k}`).filter((n) => find(n)),
  ...storage.perShowKeys().order.map((k) => `order:${k}`).filter((n) => find(n)),
])];
function remember(npub: string): void {
  last = { npub, values: new Map(names({}).map((n) => [n, read(n, npub)])) };
}

/** Write what the synced settings say into this device, where it differs. */
function apply(npub: string): void {
  const r = storage.siteSettings.get(npub);
  if (!r.joined || !siteOn(npub)) return;
  const busy = engineBusy();
  let n = 0;
  quietly(() => {
    for (const name of names(r.doc)) {
      const v = valueOf(r.doc, name, find);
      if (v === undefined || same(v, read(name, npub)) || (busy && STREAMING.has(name))) continue;
      if (name === 'place' && v && !placeMayStart(npub)) continue;
      write(name, v, npub);
      n += 1;
    }
  });
  if (!n) return;
  remember(npub);
  // Never under a playing item: the next one takes the new speed.
  const { current, isPlaying } = useApp.getState();
  if (!isPlaying && current) useApp.setState({ playbackRate: resolvePlaybackRate(current) });
  say({ applied: state.applied + 1 });
}

// --- a change on this device -----------------------------------------------------------------
const schedule = createScheduledPublish('site settings');

function onWrite(key: string): void {
  const npub = storage.npub.get();
  const name = npub && storage.settingOf(key, npub);
  if (!npub || !name) return;
  const v = read(name, npub);
  if (last?.npub !== npub) return;
  const before = last.values.get(name) ?? null;
  if (same(v, before)) return;
  last.values.set(name, v);
  record(npub, name, v);
}

/** Keep a change of `name`, and send it soon. */
function record(npub: string, name: string, v: Value): void {
  const f = find(name);
  const r = storage.siteSettings.get(npub);
  // Before the first meeting everything here counts as it stands. What another account left on
  // this device does not, so there the changes are kept one by one.
  if (!f?.ok(v) || (!r.joined && !r.foreign)) return;
  storage.siteSettings.set(npub, changed(r, name, v, Date.now()));
  soon(npub);
}

function soon(npub: string, ms = SEND_AFTER_MS): void {
  if (siteOn(npub) && siteQuiet(npub) && storage.siteSettings.get(npub).joined) schedule(() => inLine(() => look(npub, false)), ms);
}

/** "Keep my place", at the PRESS: that switch also goes off by itself, which is no choice. */
export function placeChosen(npub: string, on: boolean): void {
  if (SETTINGS_SITE && (storage.siteSettings.get(npub).doc.place?.[0] ?? false) !== on) record(npub, 'place', on);
}
/** On on the other devices, and off here because of this device's signer. */
export function placeElsewhere(npub: string): boolean {
  return siteOn(npub) && storage.siteSettings.get(npub).doc.place?.[0] === true && nowSyncState(npub) !== 'on';
}

// --- the note --------------------------------------------------------------------------------
let line: Promise<void> = Promise.resolve();
const inLine = (job: () => Promise<void>): Promise<void> => (line = line.then(job).catch((e: unknown) => {
  console.warn('[site-settings]', (e as Error)?.message ?? e);
}));

/** The switch came on for this account: an emptied note gets a new copy. */
let refill: string | null = null;
/** The note that the open question is about. */
let asked: { npub: string; note: Doc; copy: { id: string; created_at: number } } | null = null;

async function look(npub: string, press: boolean, tries = 0): Promise<void> {
  const { identity } = useApp.getState();
  if (identity?.npub !== npub || !siteOn(npub)) return;
  keepSignerFact(npub);
  if (!press && !siteQuiet(npub)) return;
  say({ busy: true });
  try {
    await lookOnce(identity, press, tries);
  } catch (e) {
    if (e instanceof SignStoppedError) return;
    say({ trouble: 'signer' });
    if (!press) await siteStrike(identity, e);
    throw e;
  } finally {
    say({ busy: false });
  }
}

async function lookOnce(identity: NostrIdentity, press: boolean, tries: number): Promise<void> {
  const { npub } = identity;
  const { event, targets } = await readSiteNote(identity).catch(() => ({ event: null, targets: null }));
  if (!siteOn(npub)) return;
  // A relay that stayed silent is not "no settings": nothing starts and nothing goes out.
  if (!targets) {
    if (tries < READ_AGAIN_MS.length) setTimeout(() => void inLine(() => look(npub, false, tries + 1)), READ_AGAIN_MS[tries]);
    if (!event || !storage.siteSettings.get(npub).joined) return say({ trouble: 'relays' });
  }
  // The question about this same note is open, or was closed: not again before the next load.
  if (event && asked?.npub === npub && asked.copy.id === event.id && !storage.siteSettings.get(npub).joined) return;
  const known = storage.siteSettings.get(npub).copy;
  const isNew = !!event && supersedes(event, known);
  let note: Doc | null = null;
  if (event?.content && isNew) {
    note = await openSiteNote(identity, event, press);
    if (!siteOn(npub)) return;
    if (!note) return say({ trouble: 'newer' });
  }
  const copy = event && isNew ? { id: event.id, created_at: event.created_at } : known;
  // Read again: a change can have come while the signer was busy.
  let r = storage.siteSettings.get(npub);
  const now = Date.now();
  if (!r.joined) {
    const here = holds(npub);
    const there = event?.content ? note : null;
    if (there) {
      const { ask, differs } = meet(here, there, find);
      if (ask) {
        asked = { npub, note: there, copy: copy! };
        return say({ trouble: null, question: { differs, open: state.question?.open ?? true } });
      }
    }
    r = { ...freshRecord(), joined: true, copy, synced: now, ...begin(here, there, false, now, find) };
  } else if (event && !event.content) {
    // Emptied by REMOVE FROM NOSTR. It fills again with the next change, or when the switch
    // comes on, and not by itself because another device looked.
    r = { ...r, copy, wait: refill === npub ? Object.keys(r.doc) : r.wait };
  } else if (note) {
    r = { ...r, copy, synced: now, ...join(r.doc, note, r.wait, now) };
  } else if (targets) {
    r = { ...r, synced: r.wait.length ? r.synced : now };
  }
  storage.siteSettings.set(npub, r);
  if (targets) refill = null;
  apply(npub);
  if (targets) say({ trouble: null });
  if (r.wait.length && targets) await send(identity, targets, press, Math.max(event?.created_at ?? 0, r.copy?.created_at ?? 0));
}

async function send(identity: NostrIdentity, targets: string[], press: boolean, after: number): Promise<void> {
  const { npub } = identity;
  if (!press && !siteQuiet(npub)) return;
  const { doc } = storage.siteSettings.get(npub);
  const copy = await sendSiteNote(identity, doc, after, targets, press);
  const r = sentRecord(storage.siteSettings.get(npub), doc, copy, Date.now());
  storage.siteSettings.set(npub, r);
  if (r.wait.length) soon(npub);
  else if (siteQuiet(npub)) setTimeout(() => void inLine(() => look(npub, false)), CONFIRM_MS);
}

/** What this device brings to the first meeting. */
function holds(npub: string): Here {
  const r = storage.siteSettings.get(npub);
  const here: Here = {};
  for (const name of names(r.doc)) {
    // Another account's settings stand here: only this account's own ones, and its changes.
    const v = !r.foreign || FIELDS[name]?.account ? read(name, npub) : valueOf(r.doc, name, find);
    // Off because of the signer is no choice against "on".
    if (v === undefined || (name === 'place' && !v && !placeMayStart(npub))) continue;
    here[name] = v;
  }
  return here;
}

// --- what a person presses -------------------------------------------------------------------
/** SYNC NOW: read, join and send with one press, with every signer. The first press also finds
 *  out whether this signer answers by itself: then no press is needed any more. */
export async function syncNow(identity: NostrIdentity): Promise<void> {
  const { npub } = identity;
  say({ busy: true, trouble: null });
  if (siteSignerUntested(npub)) await testSiteSigner(identity).catch(() => 'no');
  await inLine(() => look(npub, !siteQuiet(npub)));
  say({ busy: false });
}

/** The switch "App settings" came on: read first, and send what waited. */
export function siteSwitched(npub: string): void {
  if (!SETTINGS_SITE) return;
  // Off and on is also how a person asks for a new test of the signer.
  if (!siteQuiet(npub)) storage.siteSigner.set(npub, null);
  refill = siteOn(npub) ? npub : null;
  if (refill) void inLine(() => look(npub, false));
  else { asked = null; say({ question: null, trouble: null }); }
}

/** The answer of the first meeting. Null: closed, so nothing changes and it asks again. */
export function answerMeeting(use: 'there' | 'here' | null): void {
  const q = asked;
  if (use === null) return say({ question: state.question && { ...state.question, open: false } });
  asked = null;
  say({ question: null });
  if (!q || !siteOn(q.npub) || storage.siteSettings.get(q.npub).joined) return;
  const now = Date.now();
  const from = holds(q.npub);
  storage.siteSettings.set(q.npub, { ...freshRecord(), joined: true, copy: q.copy, synced: now, ...begin(from, q.note, use === 'here', now, find) });
  apply(q.npub);
  soon(q.npub, 0);
}
export const askAgain = () => say({ question: state.question && { ...state.question, open: true } });

// --- the start -------------------------------------------------------------------------------
/** Mounted once, by `<SiteSettings>`. Nothing at all on a site without its own note. */
export function startSiteSettings(): (() => void) | undefined {
  if (!SETTINGS_SITE) return;
  let lookedAt = 0;
  const lookAgain = (npub: string) => { lookedAt = Date.now(); void inLine(() => look(npub, false)); };
  const signedIn = (npub: string | undefined) => {
    asked = null;
    last = null;
    say({ question: null, trouble: null });
    if (!npub) return;
    const owner = storage.siteOwner.get();
    const r = storage.siteSettings.get(npub);
    if (owner && owner !== npub && !r.joined) storage.siteSettings.set(npub, { ...r, foreign: true });
    if (owner !== npub) storage.siteOwner.set(npub);
    // What was changed here meanwhile, signed out or by another account, is not this account's.
    apply(npub);
    remember(npub);
    lookAgain(npub);
  };
  const stopWrites = watchSettingWrites(onWrite);
  const unsubscribe = useApp.subscribe((s, prev) => {
    if (s.identity?.npub !== prev.identity?.npub) signedIn(s.identity?.npub);
    else if (prev.isPlaying && !s.isPlaying && s.identity) apply(s.identity.npub);
  });
  signedIn(useApp.getState().identity?.npub);
  const visible = () => {
    const npub = storage.npub.get();
    if (!npub || last?.npub !== npub) return;
    if (document.visibilityState === 'visible') { if (Date.now() - lookedAt > FRONT_MS) lookAgain(npub); }
    // The page can stop for good now, and a change waits for its few seconds.
    else if (storage.siteSettings.get(npub).wait.length) soon(npub, 0);
  };
  // Another tab changed something and has kept it: this one only takes note.
  const otherTab = (e: StorageEvent) => {
    const npub = storage.npub.get();
    if (!npub || last?.npub !== npub || !e.key) return;
    const name = storage.settingOf(e.key, npub);
    if (name) last.values.set(name, read(name, npub));
    if (asked && storage.siteSettings.get(npub).joined) { asked = null; say({ question: null }); }
  };
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('online', visible);
  window.addEventListener('storage', otherTab);
  return () => {
    stopWrites(); unsubscribe();
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('online', visible);
    window.removeEventListener('storage', otherTab);
  };
}

export { siteOn, siteSigner };

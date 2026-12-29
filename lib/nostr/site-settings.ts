// The app settings that are the same on every device of one account, for ONE SITE (alpha
// today). Pure and import-free, so `npm run check:sitesettings` runs these functions and not a
// copy. The note and the signer are in `site-settings-note.ts`, the wiring in
// `site-settings-run.ts`. The whole design: docs/nostr.md, "The settings of a site".
//
// ONE RULE DECIDES: each setting carries the time of its own last change, and the later change
// wins. One time for the whole note would let a theme from the phone undo an amount from the
// computer. The join below gives the same answer on every device, in any order, twice too.
//
// NOTHING HERE STARTS A PAYMENT. Streaming on or off is not a field, and never may be one: a
// press on one device must not make another one send sats.

/** What a setting can hold. Null: "none" (no default amount, a show back at its usual order). */
export type Value = string | number | boolean | null;
/** A value, and when it was chosen (unix ms). */
export type Entry = [value: unknown, at: number];
/** The settings by name. No prototype: a name from a note may be any word. */
export type Doc = Record<string, Entry>;

/** A time more than this ahead of our clock is wrong, and wins from nothing. */
export const CLOCK_AHEAD_MS = 600_000;
/** Per-show settings that travel: the newest ones, of speed and of order each. */
export const SHOW_CAP = 100;
/** Settings this version does not know, carried for a newer one. */
export const UNKNOWN_CAP = 50;
/** The text of the note. A remote signer wraps it twice, and NIP-44 stops at 65,535 bytes. */
export const TEXT_CAP = 20_000;
const VALUE_CAP = 500;
const NAME = /^[A-Za-z][\w.:-]{0,120}$/;
const SHOW = /^[A-Za-z0-9][\w.:-]{0,110}$/;

export interface Field {
  /** The row's name in the window of the first meeting. */
  label: string;
  /** What a device holds that never changed it. */
  dflt: Value;
  /** True for a value that the control on the screen could have written. */
  ok: (v: unknown) => v is Value;
  say: (v: Value) => string;
  /** Kept per account on the device. The others are the device's, whoever is signed in. */
  account?: true;
}
/** The limits, from the modules that own them. */
export interface Limits { rates: readonly number[]; rateMax: number; rateDflt: number; amountMin: number; amountMax: number; amountDflt: number; boostMin: number }

const oneOf = (...all: Value[]) => (v: unknown): v is Value => all.includes(v as Value);
const whole = (min: number, max: number) => (v: unknown): v is Value => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const orNone = (ok: (v: unknown) => v is Value) => (v: unknown): v is Value => v === null || ok(v);
const sats = (v: Value) => (v === null ? 'none' : `${Number(v).toLocaleString('en-US')} sats`);
const onOff = (v: Value) => (v ? 'on' : 'off');
const flag = oneOf(true, false);

/**
 * Every setting that syncs, in the order the window lists them. The full sorting, with the
 * reason for each key that is NOT here, is the table in docs/storage.md.
 */
export function fieldsOf(l: Limits): Record<string, Field> {
  const amount = orNone(whole(l.boostMin, Number.MAX_SAFE_INTEGER));
  return {
    theme: { label: 'Theme', dflt: 'dark', ok: oneOf('light', 'dark'), say: String },
    speed: { label: 'Speed', dflt: 1, ok: oneOf(...l.rates), say: (v) => `${v}×` },
    boost: { label: 'Boost amount', dflt: null, ok: amount, say: sats },
    boostAll: { label: 'Boost all amount', dflt: null, ok: amount, say: sats },
    zap: { label: 'Zap amount', dflt: null, ok: amount, say: sats },
    from: { label: 'Your “From” name', dflt: null, account: true, say: (v) => (v ? `“${v}”` : 'none'),
      ok: (v): v is Value => typeof v === 'string' && v.length > 0 && v.length <= 100 && !/[\u0000-\u001f\u007f]/.test(v) },
    rail: { label: 'Wallet for boosts', dflt: null, ok: oneOf('nwc', 'spark', 'webln'), say: (v) => ({ nwc: 'NWC', spark: 'Spark', webln: 'browser wallet' })[String(v)] ?? 'none' },
    streamRate: { label: 'Streaming, each minute', dflt: l.rateDflt, ok: whole(1, l.rateMax), say: sats },
    streamAmount: { label: 'Streaming, each track', dflt: l.amountDflt, ok: whole(l.amountMin, l.amountMax), say: sats },
    // Not 'none' (both amounts off): like the main switch, that stays on its device. So it is not
    // sent, and no value from another device goes over it: that would start payments here.
    streamUnit: { label: 'Streaming pays', dflt: 'rate', ok: oneOf('rate', 'track', 'both'), say: (v) => ({ track: 'per track', both: 'per minute and per track' })[String(v)] ?? 'per minute' },
    postBoosts: { label: 'Post boosts to Nostr', dflt: true, ok: flag, say: onOff },
    postAs: { label: 'Boost posts are from', dflt: 'self', ok: oneOf('self', 'site'), say: (v) => (v === 'site' ? 'Anonymous' : 'you') },
    // After the two above: a change of those can fill this one in (`keepStreamName`).
    streamName: { label: 'Name on streamed sats', dflt: 'name', ok: oneOf('name', 'anonymous', 'none'), say: (v) => ({ name: 'your name', none: 'no name, off Nostr' })[String(v)] ?? 'Anonymous' },
    sendPlaylists: { label: 'Send playlists to Nostr', dflt: false, account: true, ok: flag, say: onOff },
    // Not `sendClips`, the name until 2026-12-27: a yes from then was for saved data that nobody
    // saw, and an old note or an old tab still carries it (lib/nostr-send.ts). Nor `postClips`, the
    // name until 2026-12-29: that yes was for a link, and now a video goes to a public server.
    postClipVideos: { label: 'Post clips to Nostr', dflt: false, account: true, ok: flag, say: onOff },
    hideSpam: { label: 'Hide likely spam', dflt: true, ok: flag, say: onOff },
    newCount: { label: 'New count on the tab', dflt: true, ok: flag, say: onOff },
    // `<sort>/<split>/<tab>`: one control row, one choice.
    favView: { label: 'View of your favorites', dflt: 'recent/all/all', ok: (v): v is Value => typeof v === 'string' && /^(recent|az)\/(all|feeds|items)\/~?[a-z0-9][a-z0-9._-]{0,39}$/.test(v),
      say: (v) => { const [sort, split, tab] = String(v).split('/'); return [sort === 'az' ? 'A to Z' : 'newest first', ...(split === 'all' ? [] : [split === 'feeds' ? 'shows' : 'items']), ...(tab === 'all' ? [] : [tab.replace('~', '')])].join(', '); } },
    // The person's choice. Whether it works here is the signer's answer (`placeHere`).
    place: { label: 'Keep my place', dflt: false, account: true, ok: flag, say: onOff },
    // "Sync my queue" is NOT a field: the first press on a device adds its whole queue to the shared
    // list, after a signer test with an event of another kind. Both belong to a press there.
  };
}

/** `speed:<show>` and `order:<show>`: one show's own setting. */
const perShow = (l: Limits): Record<string, Field> => ({
  speed: { label: 'Speed of a show', dflt: null, ok: orNone(oneOf(...l.rates)), say: (v) => (v === null ? 'as usual' : `${v}×`) },
  order: { label: 'Order of a show', dflt: null, ok: oneOf('oldest', null), say: (v) => (v ? 'oldest first' : 'newest first') },
});
const showPart = (name: string) => { const m = /^(speed|order):(.+)$/.exec(name); return m && SHOW.test(m[2]) ? m[1] : null; };

/** The rules for one name, or null for a setting that this version does not know. */
export function fieldFinder(l: Limits): (name: string) => Field | null {
  const fixed = fieldsOf(l); const shows = perShow(l);
  return (name) => (Object.hasOwn(fixed, name) ? fixed[name] : shows[showPart(name) ?? ''] ?? null);
}
export type Find = ReturnType<typeof fieldFinder>;

const empty = (): Doc => Object.create(null) as Doc;
const text = (v: unknown) => JSON.stringify(v) ?? 'null';
export const same = (a: unknown, b: unknown) => text(a) === text(b);

/** Entries from a note or the disk. A bad one goes, not the others. A value that this version
 *  cannot use stays: it is not applied (`valueOf`), and it is carried on. */
export function readDoc(v: unknown): Doc {
  const out = empty();
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [name, e] of Object.entries(v)) {
    if (!NAME.test(name) || !Array.isArray(e) || e.length !== 2) continue;
    const at: unknown = e[1];
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || text(e[0]).length > VALUE_CAP) continue;
    out[name] = [e[0] as unknown, Math.floor(at)];
  }
  return cap(out);
}

/** The newest per-show settings and unknown ones, and never more text than a signer can take. */
function cap(doc: Doc): Doc {
  const group = (name: string) => showPart(name) ?? (/^[A-Za-z]{1,24}$/.test(name) ? 'fixed' : 'unknown');
  const names = Object.keys(doc).sort((a, b) => doc[b][1] - doc[a][1] || (a < b ? -1 : 1));
  const out = empty(); const n: Record<string, number> = { fixed: 0, unknown: 0, speed: 0, order: 0 };
  let size = 0;
  // The settings with a plain name first: a long list of shows never pushes one of them out.
  for (const g of [['fixed'], ['speed', 'order', 'unknown']]) {
    for (const name of names) {
      const k = group(name);
      if (!g.includes(k)) continue;
      const cost = name.length + text(doc[name]).length + 4;
      if (n[k] >= (k === 'fixed' || k === 'unknown' ? UNKNOWN_CAP : SHOW_CAP) || size + cost > TEXT_CAP) continue;
      n[k] += 1; size += cost; out[name] = doc[name];
    }
  }
  return out;
}

/**
 * "None" on streamed sats, in the text of a note: `streamName` says "anonymous", and this name,
 * with the SAME time, says that it is None. A tab from before 2026-12-29 cannot use "none" and
 * would go on with the person's name, so it gets Anonymous. A later change by such a tab has
 * another time, and then the mark says nothing.
 */
const NONE_MARK = 'streamNone';

export function noteText(doc: Doc, site: string, app: string): string {
  const e = doc.streamName;
  const set = e?.[0] === 'none' ? { ...doc, streamName: ['anonymous', e[1]], [NONE_MARK]: [true, e[1]] } : doc;
  return JSON.stringify({ v: 1, site, app, set });
}

/** What a note says, or null for a text this version cannot read. Null is NOT "no settings":
 *  nothing may go over it. */
export function readNote(raw: string): Doc | null {
  try {
    const v = JSON.parse(raw) as { v?: unknown; set?: unknown } | null;
    if (v?.v !== 1 || !v.set || typeof v.set !== 'object' || Array.isArray(v.set)) return null;
    return withNone(readDoc(v.set));
  } catch { return null; }
}

/** The mark read back. From the disk too: a tab from before 2026-12-29 keeps it there as a name
 *  that it does not know, and the same note is not opened again after the update. */
function withNone(doc: Doc): Doc {
  const { [NONE_MARK]: mark, streamName: e } = doc;
  delete doc[NONE_MARK];
  if (mark?.[0] === true && e?.[0] === 'anonymous' && mark[1] === e[1]) doc.streamName = ['none', e[1]];
  return doc;
}

/** The value of `name` in `doc`, when this version can use it. */
export function valueOf(doc: Doc, name: string, find: Find): Value | undefined {
  const e = doc[name]; const f = find(name);
  return e && f && f.ok(e[0]) ? e[0] : undefined;
}

/** The time to write for a change made NOW: later than the one it replaces, also when this
 *  clock is behind, but not later than a time from a wrong clock. */
export function changeAt(now: number, before: Entry | undefined): number {
  return before && before[1] <= now + CLOCK_AHEAD_MS ? Math.max(now, before[1] + 1) : now;
}

const ahead = (e: Entry, now: number) => e[1] > now + CLOCK_AHEAD_MS;

/** Does `a` win from `b`? The later believable change; on a tie the same answer everywhere. */
function wins(a: Entry, b: Entry, now: number): boolean {
  const ta = ahead(a, now) ? 0 : a[1]; const tb = ahead(b, now) ? 0 : b[1];
  if (ta !== tb) return ta > tb;
  if (a[1] !== b[1]) return a[1] > b[1];
  return text(a[0]) > text(b[0]);
}

/**
 * This device's settings and the note's. `wait`: the names changed here that the note does not
 * have, before and after. Another device's send can have gone over ours, so a setting that is
 * later here than in the note waits again. But one from a clock that runs ahead is replaced only
 * by a real change (`wait`), or two devices would answer each other for ever. `held`: the names
 * that start no send (`SiteRecord.held`).
 */
export function join(mine: Doc, note: Doc, wait: readonly string[], now: number, held: readonly string[] = []): { doc: Doc; wait: string[] } {
  const all = empty(); const next: string[] = [];
  for (const name of new Set([...Object.keys(mine), ...Object.keys(note)])) {
    const m = mine[name]; const t = note[name];
    if (!m || (t && !wins(m, t, now))) { all[name] = t; continue; }
    all[name] = m;
    // The same value with another time is no news, and not worth two requests to the signer.
    if (!held.includes(name) && (!t || (!same(m[0], t[0]) && (!ahead(t, now) || wait.includes(name))))) next.push(name);
  }
  const doc = cap(all);
  return { doc, wait: next.filter((name) => doc[name]) };
}

/** One difference, in words, for the window. */
export interface Differs { name: string; label: string; there: string; here: string }

/** What this device holds: every setting by name, null for "never chosen". */
export type Here = Record<string, Value>;

/**
 * The first meeting of this device with the note. `ask`: something that was CHOSEN here stands
 * against the note, so the person decides. A device where nothing was changed asks nothing.
 * A setting that only one side has is no conflict: it goes to the other side with either answer.
 * `firm`: names that count as chosen here also at their default. A device that streams sats
 * pays by the amount that stands there, so another one never comes in with no question.
 */
export function meet(here: Here, note: Doc, find: Find, firm: readonly string[] = []): { ask: boolean; differs: Differs[] } {
  const differs = differences(here, note, find);
  return { ask: differs.some(({ name }) => !same(here[name], find(name)!.dflt) || firm.includes(name)), differs };
}

function differences(here: Here, note: Doc, find: Find): Differs[] {
  return Object.entries(here).flatMap(([name, v]) => {
    const f = find(name); const there = valueOf(note, name, find);
    // A value here that no note can hold stays here with either answer: nothing to ask.
    return !f?.ok(v) || v === null || there === undefined || same(v, there) ? [] : [{ name, label: f.label, there: f.say(there), here: f.say(v) }];
  });
}

/**
 * After the first meeting: the `firm` names whose value in `doc` may not come in with no question,
 * because this device never agreed on one (`SiteRecord.settled`). It looked before there was a
 * note, or streaming went on here later: its own default never got an entry to stand against.
 */
export const unsettled = (doc: Doc, here: Here, settled: readonly string[], firm: readonly string[], find: Find): Differs[] =>
  differences(here, doc, find).filter(({ name }) => firm.includes(name) && !settled.includes(name));

/** The settings after the first meeting. `keepHere`: this device's values stand, and go out.
 *  With no note, everything here is the start, also a default: "dark" is a value that the next
 *  device can differ from. Unless nothing at all was changed: then there is nothing to say. */
export function begin(here: Here, note: Doc | null, keepHere: boolean, now: number, find: Find): { doc: Doc; wait: string[] } {
  const mine = empty();
  const chosen = Object.entries(here).filter(([name, v]) => { const f = find(name); return f && v !== null && f.ok(v); });
  const isSet = ([name, v]: [string, Value]) => !same(v, find(name)!.dflt);
  if (!note && !chosen.some(isSet)) return { doc: mine, wait: [] };
  for (const [name, v] of chosen) {
    const there = note?.[name];
    const usable = note ? valueOf(note, name, find) : undefined;
    if (usable !== undefined && same(usable, v)) continue;
    // Theirs, when the person said so, or when this version cannot use what stands there. A
    // default that only this device has says nothing.
    if (note && (usable !== undefined ? !keepHere : !!there || !isSet([name, v]))) continue;
    mine[name] = [v, changeAt(now, there)];
  }
  return join(mine, note ?? empty(), Object.keys(mine), now);
}

/** What one device keeps on disk for one account (`bmb:site_settings:<npub>`). */
export interface SiteRecord {
  /** The first meeting is done. Before it nothing is applied and nothing is sent. */
  joined: boolean;
  /** Another account's settings stood on this device when this one signed in: they are not its own. */
  foreign?: boolean;
  doc: Doc;
  /** The names changed here that the note does not have. */
  wait: string[];
  /** The names that a boost with "Don't post" changed here (`boostWrites`): they start no send,
   *  and go out in the note of the next change that a person makes, or at SYNC NOW (`freed`). */
  held?: string[];
  /** The newest event this device sent or opened. */
  copy: { id: string; created_at: number } | null;
  /** When it last agreed with the note, unix ms. */
  synced: number;
  /** The streaming amounts that this device agreed on once: chosen here, answered, or the same.
   *  A later change of one comes in; one that is not in this list is asked about (`unsettled`). */
  settled: string[];
}
export const freshRecord = (): SiteRecord => ({ joined: false, doc: empty(), wait: [], copy: null, synced: 0, settled: [] });

export function readRecord(raw: string | null): SiteRecord {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<SiteRecord> | null;
    if (!v || typeof v !== 'object') return freshRecord();
    const doc = withNone(readDoc(v.doc));
    const c = v.copy;
    return {
      joined: v.joined === true, ...(v.foreign === true ? { foreign: true } : {}), doc,
      wait: Array.isArray(v.wait) ? [...new Set(v.wait)].filter((n) => typeof n === 'string' && !!doc[n]) : [],
      ...(Array.isArray(v.held) ? { held: [...new Set(v.held)].filter((n) => typeof n === 'string' && !!doc[n]) } : {}),
      copy: typeof c?.id === 'string' && typeof c.created_at === 'number' ? { id: c.id, created_at: c.created_at } : null,
      synced: typeof v.synced === 'number' ? v.synced : 0,
      settled: Array.isArray(v.settled) ? [...new Set(v.settled)].filter((n) => typeof n === 'string' && !!doc[n]) : [],
    };
  } catch { return freshRecord(); }
}

/** A person changed `name` here. A repeat of the same value is no change. `stays`: see `held`;
 *  a name that waits already goes on waiting. */
export function changed(r: SiteRecord, name: string, v: Value, now: number, stays = false): SiteRecord {
  const was = r.doc[name];
  const doc = empty();
  Object.assign(doc, r.doc);
  doc[name] = [v, changeAt(now, was)];
  const kept = cap(doc);
  const held = (r.held ?? []).filter((n) => n !== name && kept[n]);
  if (stays && !r.wait.includes(name)) return { ...r, doc: kept, wait: r.wait.filter((n) => kept[n]), held: [...held, name] };
  return { ...r, doc: kept, wait: [...new Set([...r.wait, name])].filter((n) => kept[n]), ...(r.held ? { held } : {}) };
}

/** A person asks for a send: what was held waits like any other change. */
export const freed = (r: SiteRecord): SiteRecord =>
  (r.held?.length ? { ...r, wait: [...new Set([...r.wait, ...r.held])], held: [] } : r);

/** `join` for the record. A name whose value another device replaced is held no more. */
export function joinRecord(r: SiteRecord, note: Doc, now: number): SiteRecord {
  const j = join(r.doc, note, r.wait, now, r.held);
  return { ...r, ...j, ...(r.held ? { held: r.held.filter((n) => same(j.doc[n], r.doc[n])) } : {}) };
}

/** After `sent` reached a relay: what changed meanwhile still waits. */
export function sentRecord(r: SiteRecord, sent: Doc, copy: { id: string; created_at: number }, now: number): SiteRecord {
  const left = (names: string[]) => names.filter((n) => !same(r.doc[n], sent[n]));
  return { ...r, copy, synced: now, wait: left(r.wait), ...(r.held ? { held: left(r.held) } : {}) };
}

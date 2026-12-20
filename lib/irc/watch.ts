/**
 * READING the channel without joining it (docs/irc.md, "Reading before JOIN").
 *
 * A second kind of socket to the same gateway: its first and only frame is
 * `HOLD WATCH <channel>`, and the service on Chad's box copies it what one
 * reader there hears, with the last lines first. NO IRC CONNECTION is made for
 * the visitor: the channel does not see them, ZeroNode does not get their
 * address, and no slot of its 3 per address is spent. So, unlike
 * `./client.ts`, this may reconnect as it likes.
 *
 * A gateway that does not know `HOLD WATCH` answers `HOLD GONE :bad hold line`,
 * and the panel then shows what it did before: an empty list until JOIN.
 */
import { ircStep, resumeWaitMs, type IrcEvent, type IrcState } from './protocol';

export type IrcMessage = Extract<IrcEvent, { type: 'message' }>;

/**
 * `on`: the service copies the channel here. `lost`: it did, and this tries to
 * get it back. `off`: not (yet), or no more tries.
 */
export type IrcReading = 'on' | 'lost' | 'off';

export interface IrcWatch {
  close(): void;
  /** The page came back: reopen a socket that may have died unseen. */
  wake(): void;
}

export interface IrcWatchOptions {
  url: string;
  channel: string;
  onMessage(m: IrcMessage): void;
  /** Each change; it starts as `off`. */
  onReading(state: IrcReading): void;
  /**
   * The lines already shown, kept by the caller: a chat that ends opens a new
   * reader on the same list, and the service sends its kept lines again.
   */
  seen?: Set<string>;
  /** The first waits between tries (default 1 s, 2 s, 4 s, then 15 s). */
  delaysMs?: number[];
  /** No `HOLD WATCHING` in this long and the socket is dropped (default 10 s). */
  answerTimeoutMs?: number;
  /** `wake` leaves a socket alone that had a frame this recently (default 30 s). */
  freshMs?: number;
}

/**
 * The `HOLD GONE` reasons that another try cannot change: the channel is not on
 * the gateway's list, or the gateway does not know `HOLD WATCH`. Every other
 * one is a state that passes (irc-hold lost ZNC, its nick is out of the
 * channel, it restarts, every place is taken), also as the FIRST answer: a
 * page opened in that minute must still get the chat.
 */
const FINAL = new Set(['not a show channel', 'bad hold line']);
/** A gateway that never once answered is left alone after this many tries, until `wake`. */
const MAX_FIRST_TRIES = 4;
/** Whole lines remembered, to drop the kept lines a reconnect sends again. Well over the service's ~50. */
const MAX_SEEN = 400;
/** The reducer drops a longer line (`MAX_LINE_BYTES`), so it must not sit in `seen` either. */
const MAX_LINE = 8191;
/** A socket that stayed up this long starts the waits over; a shorter one was a flap. */
const STEADY_MS = 10_000;

export function openIrcWatch(o: IrcWatchOptions): IrcWatch {
  // The session reducer reads the lines, so a row means the same before and
  // after JOIN. No nick: no line can be "ours", and only messages are taken.
  const state: IrcState = { phase: 'joined', nick: '', channel: o.channel, pendingNick: null };
  const seen = o.seen ?? new Set<string>();
  let ws: WebSocket | null = null;
  let closed = false;
  /** The service has answered as one that has a reader, so it is worth more tries. */
  let known = false;
  let reading: IrcReading = 'off';
  let tries = 0;
  let downSince = 0;
  let lastFrameAt = 0;
  /** When the service accepted the socket in `ws`; 0 before that. */
  let upSince = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let answerTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (retryTimer) clearTimeout(retryTimer);
    if (answerTimer) clearTimeout(answerTimer);
    retryTimer = answerTimer = null;
  };
  const setReading = (state: IrcReading) => {
    if (reading === state) return;
    reading = state;
    o.onReading(state);
  };
  const drop = () => {
    const old = ws;
    ws = null;
    clear();
    try { old?.close(1000); } catch { /* already closing */ }
  };

  const line = (raw: string) => {
    if (raw.length > MAX_LINE) return;
    // A line the service sends again carries the same `@time=` (to the ms), so
    // the whole line is its id. One with no tag has no id and always shows.
    if (raw.startsWith('@')) {
      if (seen.has(raw)) return;
      seen.add(raw);
      if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value!);
    }
    for (const e of ircStep(state, raw, Math.floor(Date.now() / 1000)).events) if (e.type === 'message') o.onMessage(e);
  };

  const stop = () => { drop(); setReading('off'); };

  const retry = () => {
    drop();
    if (closed) return;
    if (reading === 'on') setReading('lost');
    // A gateway that accepts and cuts at once must not be asked every second.
    if (upSince && Date.now() - upSince >= STEADY_MS) { tries = 0; downSince = 0; }
    upSince = 0;
    if (!known && tries >= MAX_FIRST_TRIES) return;
    if (!downSince) downSince = Date.now();
    const wait = resumeWaitMs(tries, Date.now() - downSince, { delaysMs: o.delaysMs });
    if (wait === null) return stop();
    tries++;
    // Up to half as long again: a gateway restart drops every reader at once.
    retryTimer = setTimeout(connect, wait * (1 + Math.random() / 2));
  };

  function connect() {
    drop();
    if (closed) return;
    const sock = new WebSocket(o.url);
    ws = sock;
    upSince = 0;
    lastFrameAt = Date.now();
    let accepted = false;
    answerTimer = setTimeout(() => { if (ws === sock && !accepted) retry(); }, o.answerTimeoutMs ?? 10_000);
    sock.onopen = () => { if (ws === sock) sock.send(`HOLD WATCH ${o.channel}`); };
    sock.onmessage = (ev: MessageEvent) => {
      if (ws !== sock || typeof ev.data !== 'string') return;
      lastFrameAt = Date.now();
      for (const raw of ev.data.split(/\r?\n/)) {
        if (raw.startsWith('HOLD ')) {
          const kind = raw.split(' ')[1];
          if (kind === 'WATCHING' && !accepted) {
            accepted = known = true;
            if (answerTimer) clearTimeout(answerTimer);
            answerTimer = null;
            upSince = Date.now();
            setReading('on');
          } else if (kind === 'GONE') {
            if (FINAL.has(raw.slice(raw.indexOf(':') + 1))) return stop();
            known = true;
            return retry();
          }
          continue;
        }
        if (accepted && raw) line(raw);
      }
    };
    sock.onerror = () => {};
    sock.onclose = () => { if (ws === sock) retry(); };
  }

  // A phone that slept keeps a socket with no close event. There is nothing to
  // ask over this one, so a quiet socket is opened again; `seen` drops the
  // lines that come twice.
  const wake = () => {
    if (closed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (ws && Date.now() - lastFrameAt < (o.freshMs ?? 30_000)) return;
    tries = 0;
    downSince = 0;
    connect();
  };
  const watching = typeof window !== 'undefined' && typeof document !== 'undefined';
  if (watching) {
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    document.addEventListener('visibilitychange', wake);
  }

  connect();
  return {
    wake,
    close() {
      if (closed) return;
      closed = true;
      drop();
      if (!watching) return;
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      document.removeEventListener('visibilitychange', wake);
    },
  };
}

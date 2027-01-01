import { wordlist as bip39Words } from '@scure/bip39/wordlists/english.js';
import { looksLikeSecretKey } from './nostr/npub-input';
import { isPlaybackLogLine, PLAYBACK_LOG_CAP } from './playback-log-line';

// "Report a bug": <BugReportModal> asks what happened, takes a snapshot of
// the app, and POSTs both to /api/bug-report, which files a GitHub issue with a
// server-only token. The reporter needs no GitHub account and never leaves the
// app.
//
// Isomorphic on purpose. The browser uses it to preview and pre-check, and the
// route RE-RUNS every check here, because the route is an unauthenticated
// POST and a request that never came from the modal skips the modal's checks.
//
// **THE ISSUE IS PUBLIC** (the repo is), and it is filed under the token
// owner's account. Three rules follow:
// - The snapshot is a fixed ALLOWLIST of keys (`APP_INFO_KEYS`); the route
//   drops anything else. It never carries the npub, a key, a connection
//   string, a wallet balance or a URL query/fragment (`/amber-callback`'s
//   fragment is a signer result), nor what the person listens to or how
//   their account is set up. The modal shows the user every value it
//   sends before they send it.
//   The page path's npub segment is elided (`reportPath`).
// - Free text is refused if it holds a secret (`secretInReport`: an nsec, an
//   NWC string, a 64-hex key or a BIP-39 seed phrase), in the modal AND in the
//   route.
// - Every caller-supplied string is rendered inside a code fence, so it cannot
//   @mention anyone, cross-reference another repo's issue, or draw markup,
//   under the token owner's name — one unauthenticated POST must not notify
//   strangers.
//
// WHO SENT IT is the one place a report may name the person, and only because
// they chose to: an optional one-line `sender`, their npub plus the profile
// name the app already holds, sent when they tick a box that is OFF at open.
// Never taken from the snapshot, and not under the "Include app info" box, so
// the snapshot rules above stay true. The route takes any text there, so it is
// judged as typed text: one line (`cleanSender`), `MAX_SENDER_CHARS`, the full
// secret test, and a fence of its own in the issue. The owner asked for it on
// 2026-12-04, so a listener he knows can be told when the bug is fixed.
//
// The PLAYBACK LOG (`lib/playback-log.ts`) rides under the same consent as the
// snapshot and the same three rules, plus a fourth: every line must pass
// `isPlaybackLogLine`, a character allowlist no URL, key or wallet string can
// satisfy. A line that fails is dropped, never repaired. The same ring holds
// the PAYMENT lines (`pay.*`, written by `sendBoost`, `checkLeg` and
// `resendLeg`): a rail, a result and a fixed reason word (`legLogFields`),
// never an amount, a recipient, a payment hash or an error's own text. And the
// SIGNER lines (`signer.*`, built only by `lib/nostr/signer-log.ts`): closed
// words and bounded numbers, never a label, a key, an npub, a relay, a
// connection string or the signer's own text. They do show that a remote
// signer is in use (docs/signers.md, "Signer lines in the bug report").

/**
 * The app asks for `happened` only. `expected` and `steps` were two more boxes
 * until 2027-01-01 (Chad: "I just want them to hit bug report and then
 * basically just type in what happened"); a tab open since then still sends
 * them, and their text is kept.
 */
export interface BugReportAnswers {
  happened: string;
  expected: string;
  steps: string;
}

/**
 * The snapshot's keys, in the order the issue lists them, with their labels.
 *
 * App STATE only, never facts about the PERSON: no npub, key, connection
 * string, balance or URL query, and also nothing that says what they listen
 * to or how they set up their account — no now-playing title, feed or episode
 * guid, position, favorites counts or signer type (all removed 2026-11-04 at
 * the owner's request). `browser` is a coarse family (`coarseBrowser`), never
 * the user-agent string. A key added here reaches a public issue.
 */
export const APP_INFO_KEYS = [
  ['site', 'Site'],
  ['build', 'Build'],
  ['page', 'Page'],
  ['installedApp', 'Installed app'],
  ['online', 'Online'],
  ['viewport', 'Viewport'],
  ['browser', 'Browser'],
  ['signedIn', 'Signed in'],
  ['wallets', 'Wallets connected'],
  ['boostRail', 'Boost rail'],
  ['streaming', 'Streaming sats'],
  ['favoritesSync', 'Favorites sync'],
  ['medium', 'Medium'],
  ['playback', 'Playback'],
  ['live', 'Live status'],
] as const;

export type AppInfoKey = (typeof APP_INFO_KEYS)[number][0];
export type AppInfo = Partial<Record<AppInfoKey, string>>;

export const MAX_ANSWER_CHARS = 4000;
export const MAX_INFO_VALUE_CHARS = 400;
/** Room for a profile name and an npub (63 characters) on one line. */
export const MAX_SENDER_CHARS = 120;

export type ReportSecret = 'nsec' | 'nwc' | 'hex' | 'mnemonic';

// A seed phrase is 12 to 24 words; 12 in a row is the shortest one there is.
const MNEMONIC_RUN = 12;
const BIP39 = new Set<string>(bip39Words);
const HEX_KEY = /^(?:0x)?[0-9a-f]{64}$/i;
// "1." / "2)" / "3:" numbering in a pasted seed list neither counts nor breaks a run.
const NUMBERING = /^\d{1,2}[.):]?$/;

// The issue is public, so a pasted key is burnt the moment it is filed. Every
// RUN OF LETTERS AND DIGITS is tested, not every whitespace-separated token: a
// key is one such run, and a key glued to other text — `"nsec":"nsec1…"`,
// `key=nsec1…`, `sk:<hex>` — is as public as one pasted alone. A whitespace
// split missed every one of those until 2026-11-26 (full-code review,
// 2026-11-19); `textHoldsSecret` (lib/nostr/npub-input.ts) already used runs.
// `looksLikeSecretKey` is a prefix test that never decodes; an NWC string is a
// spending credential, found ANYWHERE in the text.
//
// `typed` adds the two tests that cannot tell a secret from an ordinary value
// by shape alone, and so run on what the USER TYPED only, never on the
// snapshot: a 64-hex token (a raw private key — and also an event id or a
// pubkey, which is why the refusal names the bech32 forms as the way round
// it; feeds use sha256 hex as an episode guid, so the snapshot would refuse
// every report about one), and a run of 12+ BIP-39 words (the Spark wallet's
// seed, which is the whole wallet). English prose does not produce 12 list
// words in a row: "the", "a", "to", "is" and "it" are not on the list.
export function secretInReport(text: string, typed = true): ReportSecret | null {
  if (/nostr\+walletconnect:/i.test(text)) return 'nwc';
  const runs = text.split(/[^a-z0-9]+/i).filter(Boolean);
  if (runs.some((r) => looksLikeSecretKey(r))) return 'nsec';
  if (!typed) return null;
  // The hex test splits on whitespace and the characters that GLUE a value to
  // its name (`"`, `'`, `:`, `=`, brackets), but NOT on `/` or `.`: a 64-hex
  // name inside a URL — a nostr.build image, an event link — is the URL's, and
  // refusing every report that pastes one would teach people to stop pasting.
  for (const raw of text.split(/[\s"'`,;:=(){}[\]<>]+/)) {
    if (HEX_KEY.test(raw.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, ''))) return 'hex';
  }
  // The seed words are read off the same runs as the key, so a phrase glued to
  // its name (`"mnemonic":"word word …"`) counts its first word.
  let run = 0;
  for (const r of runs) {
    if (NUMBERING.test(r)) continue;
    run = BIP39.has(r.toLowerCase()) ? run + 1 : 0;
    if (run >= MNEMONIC_RUN) return 'mnemonic';
  }
  return null;
}

const BROWSERS = ['Edge', 'Samsung Internet', 'Opera', 'Firefox', 'Chrome', 'Safari'] as const;
const SYSTEMS = ['Android', 'iOS', 'Windows', 'macOS', 'ChromeOS', 'Linux'] as const;
const COARSE_BROWSER = new RegExp(
  `^(?:${BROWSERS.join('|')}|Other browser)(?: \\d{1,4})?, (?:${SYSTEMS.join('|')}|Other OS)$`,
);

/**
 * A user-agent reduced to browser family, major version and OS family, e.g.
 * `Chrome 131, Android`. The full string carries the device model and minor
 * versions, which narrow a public reporter down. The output is built from two
 * fixed lists, so nothing from the input reaches the issue but one number.
 * Idempotent: the route re-runs it on what the modal sent.
 */
export function coarseBrowser(ua: string): string {
  if (COARSE_BROWSER.test(ua)) return ua;
  const pick: [(typeof BROWSERS)[number], RegExp][] = [
    ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
    ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
    ['Opera', /\b(?:OPR|OPiOS)\/(\d+)/],
    ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
    ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
    ['Safari', /\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//],
  ];
  let browser = 'Other browser';
  for (const [name, re] of pick) {
    const m = ua.match(re);
    if (m) { browser = `${name} ${m[1].slice(0, 4)}`; break; }
  }
  const os = /\b(?:iPhone|iPad|iPod)\b/.test(ua) ? 'iOS'
    : /\bAndroid\b/.test(ua) ? 'Android'
      : /\bCrOS\b/.test(ua) ? 'ChromeOS'
        : /\bWindows\b/.test(ua) ? 'Windows'
          : /\bMac OS X\b|\bMacintosh\b/.test(ua) ? 'macOS'
            : /\bLinux\b/.test(ua) ? 'Linux'
              : 'Other OS';
  return `${browser}, ${os}`;
}

/**
 * The page path with every NIP-19 segment elided. `/npub/<npub>` and
 * `/live/<npub>` name a person, and on the reporter's own profile that person
 * is the reporter. `/stream/<naddr>` names a live stream AND its host's pubkey,
 * which says what the reporter was watching — the snapshot carries nothing
 * about what someone listens to (`APP_INFO_KEYS`), and until 2026-11-26 this
 * one segment did. `nevent`/`note` name an event the same way, and a secret key
 * in a path is elided rather than refused. The route re-runs it, because the
 * POST is unauthenticated.
 */
const NIP19_SEGMENT = /^(?:nostr:)?(?:npub1|nprofile1|naddr1|nevent1|note1|nsec1|ncryptsec1)/i;
export function reportPath(pathname: string): string {
  return pathname
    .split('/')
    .map((seg) => {
      let s = seg;
      try { s = decodeURIComponent(seg); } catch { /* keep the raw segment */ }
      return NIP19_SEGMENT.test(s) ? '…' : seg;
    })
    .join('/');
}

// Control characters (line breaks included) and the Unicode line and paragraph
// separators become a space.
const SENDER_BREAKS = /[\p{Cc}\u2028\u2029]/gu;
// Characters that show nothing are DELETED, not spaced: the bidi controls that
// reorder what a reader sees, zero-width spaces and the word joiner (which
// split `nsec1` into two runs the secret test would not see), the BOM, and the
// Unicode tag block (invisible text for an LLM that reads the issue). The
// zero-width JOINER stays: emoji names are built with it.
const SENDER_INVISIBLE = /[\u061C\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

/**
 * The "Who sent it" text as one plain line: no line break, no control or bidi
 * character, single spaces, trimmed. It does NOT cap: `senderFromProfile`
 * keeps to `MAX_SENDER_CHARS`, and `parseBugReport` refuses a longer one, as it refuses a long answer. Idempotent: the route
 * re-runs it on what the modal sent.
 */
export function cleanSender(raw: string): string {
  return raw.replace(SENDER_INVISIBLE, '').replace(SENDER_BREAKS, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * What "Include my Nostr name" sends: `Name (npub1…)`, or the npub
 * alone when the app has no profile name, or one that looks like a key (the
 * route would refuse it, and nobody can edit it in the window). The name is cut, never the npub, so
 * the line fits `MAX_SENDER_CHARS`. The name is relay data, as hostile as
 * typed text, so it is cleaned the same way and the issue fences it.
 */
export function senderFromProfile(npub: string, name?: string): string {
  const n = cleanSender(name ?? '');
  const room = MAX_SENDER_CHARS - npub.length - 3; // " (" and ")"
  if (!n || room < 2 || secretInReport(n)) return npub;
  let short = n;
  if (n.length > room) {
    // Whole code points only, so an emoji is never cut in half.
    short = '';
    for (const ch of n) {
      if (short.length + ch.length > room - 1) break;
      short += ch;
    }
    short = `${short.trimEnd()}…`;
  }
  return `${short} (${npub})`;
}

/**
 * Validates a request body into a report, or returns the reason it is refused.
 * Unknown snapshot keys are DROPPED, never passed through.
 */
export function parseBugReport(
  raw: unknown,
):
  | { ok: true; answers: BugReportAnswers; info: AppInfo; log: string[]; sender: string }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid report' };
  const r = raw as { answers?: unknown; info?: unknown; log?: unknown; sender?: unknown };
  const a = (r.answers && typeof r.answers === 'object' ? r.answers : {}) as Record<string, unknown>;
  const answers: BugReportAnswers = { happened: '', expected: '', steps: '' };
  for (const k of ['happened', 'expected', 'steps'] as const) {
    const v = a[k];
    if (v === undefined) continue;
    if (typeof v !== 'string') return { ok: false, error: `invalid ${k}` };
    if (v.length > MAX_ANSWER_CHARS) return { ok: false, error: 'report too long' };
    answers[k] = v.trim();
  }
  if (!answers.happened) return { ok: false, error: 'describe what happened' };

  // Optional. Absent, null or blank is "not given", and the report files as before.
  let sender = '';
  if (r.sender != null) {
    if (typeof r.sender !== 'string') return { ok: false, error: 'invalid name' };
    sender = cleanSender(r.sender);
    if (sender.length > MAX_SENDER_CHARS) return { ok: false, error: 'name too long' };
  }

  const info: AppInfo = {};
  const i = (r.info && typeof r.info === 'object' ? r.info : {}) as Record<string, unknown>;
  for (const [k] of APP_INFO_KEYS) {
    const v = i[k];
    if (typeof v === 'string' && v) info[k] = v.slice(0, MAX_INFO_VALUE_CHARS);
  }
  if (info.page) info.page = reportPath(info.page);
  if (info.browser) info.browser = coarseBrowser(info.browser);

  // The NEWEST lines are kept: the end of the log is where the bug is.
  const log = (Array.isArray(r.log) ? r.log : [])
    .filter((l): l is string => typeof l === 'string' && isPlaybackLogLine(l))
    .slice(-PLAYBACK_LOG_CAP);

  // The name is judged as TYPED text: anything can stand in it, so an nsec in
  // place of an npub is refused here, with the hex and seed tests.
  const typed = [answers.happened, answers.expected, answers.steps, sender].join('\n');
  const app = [...Object.values(info), ...log].join('\n');
  if (secretInReport(typed) || secretInReport(app, false)) {
    return { ok: false, error: 'the report contains a secret key, seed phrase or wallet string' };
  }
  return { ok: true, answers, info, log, sender };
}

export function bugReportTitle(answers: BugReportAnswers): string {
  // The title is not fenced, so its `@` and `#` become their full-width forms:
  // no mention, no cross-reference, same reading.
  const first = answers.happened.split('\n')[0].trim().replace(/\s+/g, ' ')
    .replace(/@/g, '＠').replace(/#/g, '＃');
  const short = first.length > 80 ? `${first.slice(0, 77)}…` : first;
  return `[BMB] ${short || 'Bug report'}`;
}

// A fence longer than any backtick run in the text, so the text cannot close
// it (CommonMark). Inside a fence nothing is a mention, link or reference.
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}text\n${text}\n${fence}`;
}

export function bugReportBody(
  answers: BugReportAnswers,
  info: AppInfo,
  log: string[] = [],
  sender = '',
): string {
  const infoLines = APP_INFO_KEYS
    .filter(([k]) => info[k])
    .map(([k, label]) => `${label}: ${info[k]}`)
    .join('\n');
  // Only the parts that are there: no "(not given)" sections.
  const part = (heading: string, text: string, ...note: string[]) =>
    (text ? [`### ${heading}`, fenced(text), ...note, ''] : []);
  // "What happened" and "App snapshot" are also the field labels of
  // `.github/ISSUE_TEMPLATE/bug.yml`, so a bug filed on GitHub reads like one
  // filed from the app. Rename both together (`e2e:bugreport` compares them).
  return [
    ...part('What happened', answers.happened),
    ...part('What they expected', answers.expected),
    ...part('Steps to reproduce', answers.steps),
    ...part('App snapshot', infoLines),
    // Before the long log, so it is seen. Fenced like every caller string: a
    // leading `@` pings nobody. The line under it says what it is: the route
    // takes anyone's name or npub, so it is a hint for the owner, never an
    // identity or an instruction.
    ...part('Who sent it', sender, '_Given by the reporter. Not verified._'),
    ...part('Playback and payment log (UTC, oldest first)', log.join('\n')),
    '_Sent from the in-app bug report._',
  ].join('\n');
}

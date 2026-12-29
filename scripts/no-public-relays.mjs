// A WebSocket that opens to THIS MACHINE only. Import it FIRST, before
// anything that imports nostr-tools, and nothing in the process can open a
// socket to a public relay.
//
// Usage, as the first import of a script:
//   import { relayGuard } from './no-public-relays.mjs';
//
// SINCE 2026-12-19 IT IS THE ONE FENCE OF EVERY TEST (Chad: no test posts anything to
// a public Nostr relay, BoostBox, podping or a webhook, also not from a throwaway key;
// test notes were counted as real ones). It has three sides, all in this file:
//   - this NODE process: the socket below, and `fetch` / `http(s).request` through
//     `sendRefused`. `scripts/cdp.mjs` imports this file, so every e2e script has it;
//   - the PAGE: `pageFence`, which `cdp.mjs` puts in every tab before the page's code;
//   - the TEST SERVER: `scripts/test-server.mjs` (`npm run e2e:server`) preloads this file
//     into `next dev` / `next start`. `requireFence(url)` refuses a Next server without it.
// `check:testfence` fails when a script starts a browser or a server around it.
//
// WHY IT EXISTS. On 2026-11-17 nine runs of e2e:mentions put 117 test boost
// notes on relay.primal.net and relay.fountain.fm, under one-time keys nobody
// holds, so they can never be deleted (lib/nostr/test-boost-notes.ts). That
// script checked isolation instead of enforcing it: it probed the public relays,
// skipped the one section it believed published to them, and was wrong about
// which sections did. A guard that knows the rule needs no list of sections.
//
// WHY IT WORKS WHERE AN EARLIER ONE DID NOT. e2e:mentions once tried to swap
// the socket after its imports, and nothing reached the constructor: static
// imports are hoisted, so nostr-tools had already read the global `WebSocket`
// when its module evaluated (`var _WebSocket = WebSocket` in its pool), and
// every SimplePool after that was built with the real one. ES modules evaluate
// their static imports in source order, so a module imported FIRST runs before
// nostr-tools loads, and this one replaces the global then. nostr-tools'
// AbstractRelay also falls back to the global at construction, which this
// covers too.
//
// AND IT MUST PROVE IT. A guard that is not in the path records nothing and
// looks exactly like a guard with nothing to block — the failure the earlier
// attempt had. `relayGuard.opened` counts every socket the guard let through,
// so a script can assert that its local publishes went through it, and
// `expectRefusal(url, fn)` lets a script aim the SHIPPING publish path at a
// public-looking URL and confirm the guard refused it, before the run starts.
// Use an `.invalid` host for that (RFC 2606): if the guard were not in the
// path, the connection would still fail on DNS and carry nothing.
//
// ANY OTHER refused socket ends the process at once, exit 1, with the URL —
// before a byte is sent. A refusal is a broken test, never a skipped one.

import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
import { fixedDns, fixedFetch } from './fixed-feeds.mjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

// ── The rules ────────────────────────────────────────────────────────────────
// `sendRefused` and `socketRefused` also run INSIDE THE PAGE, from their own source text
// (`PAGE_FENCE`): each must use its arguments and browser globals only.

/** True for a socket URL that is not on this machine. A relative or broken URL is refused too. */
export function socketRefused(url) {
  try {
    const u = new URL(url);
    return !/^(wss?|https?):$/.test(u.protocol) || !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  } catch {
    return true;
  }
}

/**
 * True for a request that would SEND something off this machine. A read passes: the app
 * under test reads feeds and Podcast Index. The method alone does not tell them apart:
 * `hub/pubnotify` and the podping pusher are GETs that write for good, and Podcast Index's
 * batch lookups, the read index's and this app's own are POSTs that only read.
 * `index` is NOSTR_INDEX_URL. A reserved name (.test, .invalid, .example) goes nowhere.
 */
export function sendRefused(method, url, index = '') {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) || /(^|\.)(test|invalid|example|localhost)$/.test(u.hostname)) return false;
  if (/^(GET|HEAD|OPTIONS)$/i.test(method || 'GET')) {
    return /pubnotify|\/add\/by/i.test(u.pathname) || (u.searchParams.has('url') && u.searchParams.has('reason'));
  }
  if (!/^POST$/i.test(method)) return true;
  if (u.hostname === 'api.podcastindex.org' && /^\/api\/1\.0\/(podcasts|episodes)\/batch\//.test(u.pathname)) return false;
  if (/^\/api\/(by-guid|episode-by-guid)\/batch$/.test(u.pathname)) return false;
  if (index && u.origin === new URL(index).origin && /^\/pi\/(podcasts|episodes)$/.test(u.pathname)) return false;
  // Spark's operators: `e2e:spark` opens an empty wallet from a throwaway seed and pays
  // nothing. They are no relay and publish nothing.
  return !/(^|\.)(spark\.(lightspark\.com|flashnet\.xyz)|api\.lightspark\.com|spark-operator\.breez\.technology)$/.test(u.hostname);
}

/** The name of the CDP binding that a page reports a refusal through (`cdp.mjs`). */
export const FENCE_BINDING = '__bmbRefused';

/**
 * The page's side, for `Page.addScriptToEvaluateOnNewDocument` (or Playwright's
 * `addInitScript`) BEFORE the first navigation. An outside socket goes to `relay` on this
 * machine instead; an outside send rejects as a failed network does. A script's own
 * stand-in wraps this one, so a stand-in that passes a public URL on reaches the fence.
 *
 * `launchChrome` gives an EMPTY local relay that answers and stores, which is what a
 * throwaway key finds on a public one. With a dead port in its place the app rightly
 * says that it could not verify a read, and tests of other things failed on that
 * (the Public dialog of e2e:accountmenu). The default is a dead port, for a page that
 * needs no relay.
 */
export const pageFence = (relay = 'ws://127.0.0.1:9/') => `(() => {
  if (window.WebSocket?.__bmbFence) return;
  const socketRefused = ${socketRefused};
  const sendRefused = ${sendRefused};
  const abs = (u) => { try { return new URL(u instanceof Request ? u.url : String(u), document.baseURI).href; } catch { return String(u); } };
  const report = (what, url) => { try { const u = new URL(url); window.${FENCE_BINDING}?.(what + ' ' + u.origin + u.pathname); } catch {} };
  const Real = window.WebSocket;
  function Local(url, protocols) {
    let target = url;
    if (socketRefused(abs(url))) { report('socket', abs(url)); target = ${JSON.stringify(relay)}; }
    // As what was asked for (\`new.target\`): a stand-in that \`extends\` this one keeps its own \`send\`.
    return Reflect.construct(Real, protocols === undefined ? [target] : [target, protocols], new.target ?? Local);
  }
  Local.prototype = Real.prototype;
  Real.prototype.constructor = Local;
  Object.assign(Local, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3, __bmbFence: true });
  window.WebSocket = Local;
  const realFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = abs(input); const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (!sendRefused(method, url)) return realFetch.call(this, input, init);
    report(method, url);
    return Promise.reject(new TypeError('Failed to fetch (test fence)'));
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (sendRefused(method, abs(url))) { report(method, abs(url)); return open.call(this, method, 'http://127.0.0.1:9/', ...rest); }
    return open.call(this, method, url, ...rest);
  };
  const beacon = navigator.sendBeacon?.bind(navigator);
  if (beacon) navigator.sendBeacon = (url, data) => (sendRefused('POST', abs(url)) ? (report('POST', abs(url)), false) : beacon(url, data));
})();`;
export const PAGE_FENCE = pageFence();

// ── This process ─────────────────────────────────────────────────────────────

/** The path on which a fenced test server says what it refused. Never an app route. */
export const FENCE_PATH = '/__bmb-test-fence';
/** Set by `scripts/test-server.mjs`: this process is a test server, not a script. */
const IS_SERVER = process.env.BMB_TEST_SERVER === '1';
/** A test server's outside sockets open here instead, when a script gives it a relay of its own. */
const STAND_IN_RELAY = process.env.BMB_FENCE_RELAY ?? '';

export const relayGuard = {
  /** Every socket URL the guard let through, in order. */
  opened: [],
  /** Every socket URL the guard refused, in order. */
  refused: [],
  /** The one HOST a self-test may aim at without ending the process. A host,
   *  not a URL: nostr-tools normalizes a relay URL before it opens it. */
  expectedHost: null,
  /** Every send the guard refused, as `METHOD origin/path`: no query, it can hold a secret. */
  sends: [],
};

const Real = globalThis.WebSocket;
if (typeof Real !== 'function') {
  console.error('no-public-relays: this Node has no global WebSocket to guard (Node 22 or newer has one).');
  process.exit(1);
}

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

/** `url` without its query, which can hold a secret. */
const bare = (url) => url.replace(/[?#].*$/, '');

function isLocal(url) {
  const u = parse(url);
  return !!u && (u.protocol === 'ws:' || u.protocol === 'wss:') && LOOPBACK.has(u.hostname);
}

class LocalOnlyWebSocket extends Real {
  constructor(url, protocols) {
    const href = String(url);
    if (!isLocal(href)) {
      relayGuard.refused.push(bare(href));
      // A route that reads a relay must see a dead relay, not a dead server.
      if (!IS_SERVER && (!relayGuard.expectedHost || parse(href)?.hostname !== relayGuard.expectedHost)) {
        console.error(`\n  REFUSED: something tried to open ${bare(href)}.`);
        console.error('  Only a relay on this machine may be used here. Nothing was sent; the run stops.');
        process.exit(1);
      }
      if (!IS_SERVER || !isLocal(STAND_IN_RELAY)) throw new Error(`no-public-relays: refused ${bare(href)}`);
      super(STAND_IN_RELAY, protocols);
      return;
    }
    super(url, protocols);
    relayGuard.opened.push(href);
  }
}

globalThis.WebSocket = LocalOnlyWebSocket;

// nostr-tools keeps the class it saw when it loaded. Loaded before this file, it holds the
// real one: then a socket may open, but nothing is ever said on it.
const realSend = Real.prototype.send;
Real.prototype.send = function send(data) {
  if (!isLocal(this.url)) {
    relayGuard.refused.push(bare(this.url));
    throw new Error(`no-public-relays: refused to send to ${bare(this.url)}`);
  }
  return realSend.call(this, data);
};

function refuseSend(method, url) {
  if (!sendRefused(method, url, process.env.NOSTR_INDEX_URL)) return false;
  const u = new URL(url);
  const line = `${String(method).toUpperCase()} ${u.origin}${u.pathname}`;
  relayGuard.sends.push(line);
  console.warn(`[test-fence] refused ${line}`);
  return true;
}

const realFetch = globalThis.fetch;
globalThis.fetch = function fetch(input, init) {
  const asked = typeof input === 'object' && input !== null && 'url' in input ? input : null;
  const url = asked ? asked.url : String(input);
  if (refuseSend(init?.method ?? asked?.method ?? 'GET', url)) return Promise.reject(new TypeError('fetch failed (test fence)'));
  return realFetch(input, init);
};

// What does not use `fetch` (a package with its own HTTP client).
for (const [mod, scheme] of [[http, 'http:'], [https, 'https:']]) {
  const real = mod.request;
  mod.request = function request(first, ...rest) {
    const opts = { ...(first instanceof URL || typeof first === 'string' ? {} : first), ...(typeof rest[0] === 'object' ? rest[0] : {}) };
    const name = String(opts.hostname ?? opts.host ?? 'localhost');
    const host = /^[^[].*:.*:/.test(name) ? `[${name}]` : name.replace(/:\d+$/, '');
    const url = first instanceof URL || typeof first === 'string' ? String(first)
      : `${opts.protocol ?? scheme}//${host}${opts.port ? `:${opts.port}` : ''}${opts.path ?? '/'}`;
    // The client of the `ws` package: a GET that becomes a socket, past the class above.
    if (Object.keys(opts.headers ?? {}).some((h) => /^upgrade$/i.test(h)) && socketRefused(url)) {
      relayGuard.refused.push(bare(url));
      throw new Error(`no-public-relays: refused ${bare(url)}`);
    }
    if (refuseSend(opts.method ?? 'GET', url)) throw new Error('request failed (test fence)');
    return real.call(this, first, ...rest);
  };
  // Node's own `get` calls the `request` it was born with.
  mod.get = (...args) => { const r = mod.request(...args); r.end(); return r; };
}
syncBuiltinESMExports();

if (IS_SERVER) {
  // The invented shows of the tests. In front of the fence: what it answers goes nowhere.
  fixedDns();
  globalThis.fetch = fixedFetch(globalThis.fetch);
  // Answered before Next sees the request, so no build and no route of the app knows it.
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, req, res, ...rest) {
    if (event === 'request' && req.url === FENCE_PATH) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ fence: true, sockets: relayGuard.refused, sends: relayGuard.sends }));
      return true;
    }
    return emit.call(this, event, req, res, ...rest);
  };
}

/**
 * Scripts that may open a LIVE site, by file name, each with its reason. They still have
 * the page's fence: they read, and cannot send, publish or pay.
 */
export const LIVE_READERS = {
  'e2e-beta.mjs': 'reads the beta badge on the deployed beta and production sites, signed out',
  'shoot-screenshots.mjs': 'takes the README pictures of the production site, signed out',
};

const THIS_SCRIPT = basename(process.argv[1] ?? '');
/** origin -> what it is, so a script asks each server once. */
const asked = new Map();
/** origin -> what its server had refused before this run. */
const before = new Map();

async function originKind(origin) {
  const { hostname } = new URL(origin);
  if (!LOOPBACK.has(hostname)) {
    if (/(^|\.)(test|invalid|example|localhost)$/.test(hostname)) return 'stub';
    return Object.hasOwn(LIVE_READERS, THIS_SCRIPT) ? 'live' : 'outside';
  }
  const r = await realFetch(origin + FENCE_PATH, { redirect: 'manual' }).catch(() => null);
  if (!r) return 'down';
  const body = await r.text();
  if (r.ok && body.startsWith('{"fence":true')) {
    before.set(origin, JSON.parse(body));
    return 'fenced';
  }
  return body.includes('/_next/') ? 'open' : 'stub'; // a script's own small file server
}

/** The fenced test servers this run used. */
export const fencedOrigins = () => [...asked].filter(([, k]) => k === 'fenced').map(([o]) => o);

/** What a fenced test server refused in this run, or null when it does not answer. */
export async function serverRefusals(origin) {
  const now = await realFetch(origin + FENCE_PATH).then((r) => r.json()).catch(() => null);
  const old = before.get(origin);
  return now && old ? { ...now, sockets: now.sockets.slice(old.sockets.length), sends: now.sends.slice(old.sends.length) } : now;
}

/**
 * End the process (exit 2) unless a test may use the server at `url`: the app started by
 * `npm run e2e:server`, a script's own stub server, or a live site that `LIVE_READERS`
 * names for this script. `cdp.mjs` asks it before every navigation.
 */
export async function requireFence(url) {
  const { origin, protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') return;
  let kind = asked.get(origin);
  if (!kind) {
    kind = await originKind(origin);
    if (kind !== 'down') asked.set(origin, kind);
  }
  if (kind === 'open') {
    console.error(`Refusing ${origin}: this app server can post to BoostBox, podping, a webhook or a relay.`);
    console.error('Start it with `npm run e2e:server -- dev -p <port>` or, after `npm run build`,');
    console.error('`npm run e2e:server -- start -p <port>`, with the same environment variables (docs/testing.md).');
    process.exit(2);
  }
  if (kind === 'outside') {
    console.error(`Refusing ${origin}: it is not this machine, and ${THIS_SCRIPT} is not in LIVE_READERS (scripts/no-public-relays.mjs).`);
    process.exit(2);
  }
}

/**
 * Run `fn` with `url` allowed to be refused without ending the process, and
 * answer whether the guard refused it. `fn` should aim the shipping code at
 * `url`; `true` means the guard sits in front of that code's sockets.
 */
export async function expectRefusal(url, fn) {
  const host = parse(url)?.hostname;
  if (!host || LOOPBACK.has(host)) throw new Error(`expectRefusal needs a non-local relay URL, got ${url}`);
  const before = relayGuard.refused.length;
  relayGuard.expectedHost = host;
  try {
    await fn();
  } catch {
    // The refusal surfaces as a failed publish, which is the point.
  } finally {
    relayGuard.expectedHost = null;
  }
  return relayGuard.refused.slice(before).some((u) => parse(u)?.hostname === host);
}

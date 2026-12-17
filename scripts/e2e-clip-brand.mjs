// e2e for "Open in Boost Me Bitch" on a clip page (components/clips/clip-view.tsx,
// lib/clip-links.ts), in a real browser at 390 x 844 under CDP device emulation
// (mobile: true), then at 1280 x 800. docs/ui.md, "Clips".
//
// ASKED FOR (Chad, 2026-12-17, "Clip link 1"): a clip note's link is the Buddy address from
// both sites (Chad's link rule: playlists and clips use the Buddy origin), so the Buddy
// clip page offers the same clip on Boost Me Bitch, where a listener's sign-in and wallet are.
//
// Needs a dev server with the clips switch and a LOCAL Postgres (it saves one clip):
//   COMMUNITY_DB_URL=postgres://postgres:test@localhost:54329/postgres NEXT_PUBLIC_CLIPS=on \
//   NEXT_PUBLIC_BRAND=buddy npm run dev -- -p 3142
//   APP_URL=http://localhost:3142 npm run e2e:clipbrand
// `-- --bmb` against a server WITHOUT NEXT_PUBLIC_BRAND (what alpha and production run):
// the page shows no such link. It refuses a non-local APP_URL (scripts/local-target.mjs).
// It needs the network for one thing: the page reads the clip's episode from Podcast Index.
//
// NOTHING REACHES A PUBLIC RELAY: every relay socket the page opens goes to a closed local
// port (the dev server's own socket is left alone). The clip is a real row, saved by a
// NIP-98-signed POST with a throwaway key, and deleted at the end by that key.
//
// WHAT IT PINS (Buddy):
//   1. At 390 x 844: one link reading "Open in Boost Me Bitch", its href exactly
//      https://www.boostmebitch.com/clip/<id>, no target (same tab), 44 high and at least
//      24 wide, FIRST in the quiet secondary row (`data-clip-secondary`, with the hearts)
//      UNDER the button row, not in it (⚡ ZAP stays the row's last button; Chad, 2026-12-17:
//      "keep them simple"). No sideways scroll.
//   2. At 1280 x 800: the same but at least 24 high (a pointer screen), the button row on
//      one line.
// With `--bmb`: no `[data-clip-open-other]` once the row has drawn, at both widths.
// On BOTH builds: the server-rendered `og:url` is https://www.boostmebuddy.com/clip/<id>, the
// clip's public address (Chad's link rule), never the serving site's own origin.
// Not here: a tap that opens the Boost Me Bitch Android app (needs a phone).
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';
import { getToken } from 'nostr-tools/nip98';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';

const BMB = process.argv.includes('--bmb');
const APP = localAppUrl('http://localhost:3142');
await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start the dev server (see the top of this file).`);

/** The original site's origin, the one the link must name. */
const BITCH = 'https://www.boostmebitch.com';
/** The clip's public origin (`CLIP_LINK_ORIGIN`), on every build. */
const BUDDY = 'https://www.boostmebuddy.com';
/** Chad and Reed (candr) 017: a podcast episode with its own guids. */
const FEED = '7c6f7875-2b73-491e-b32c-e2c8d6e91d53';
const ITEM = '7140a3ca-8d28-43f3-8255-016e1e8e2a85';

// A port nothing listens on: every relay socket fails at once and nothing leaves the machine.
const closedPort = await new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const DEAD = `ws://127.0.0.1:${closedPort}`;

// ---- the clip: a real row on the LOCAL database ------------------------------------
const sk = generateSecretKey();
const IP_RUN = 20 + (randomBytes(1)[0] % 200);
let ipn = 0;
async function call(method, path, body) {
  const h = { 'x-real-ip': `10.${IP_RUN}.92.${++ipn}` };
  if (body !== undefined) h['content-type'] = 'application/json';
  h.authorization = await getToken(`${APP}${path.split('?')[0]}`, method, (e) => finalizeEvent(e, sk), true, body);
  const res = await fetch(`${APP}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const saved = await call('POST', '/api/clips', { draft: {
  feedGuid: FEED, itemGuid: ITEM, enclosureUrl: 'https://cdn.example.com/x.mp3', durationSec: 3600,
  startSec: 61, endSec: 95.5, title: 'E2E open in the other brand', visibility: 'public', ownerName: '',
  snapshot: { episodeTitle: 'e2e', showTitle: 'e2e' },
} });
if (saved.status !== 201 || !saved.body?.id) {
  console.error(`could not save the clip: status ${saved.status} ${JSON.stringify(saved.body)}`);
  process.exit(2);
}
const ID = saved.body.id;
const cleanup = async () => {
  const r = await call('DELETE', `/api/clips/${ID}`);
  if (r.status !== 200 && r.status !== 204) console.log(`  (could not delete clip ${ID}: status ${r.status})`);
};

// ---- the browser ---------------------------------------------------------------
const { page } = await launchChrome({ name: `clipbrand-${process.env.CLAUDE_CODE_SESSION_ID || 'local'}`, args: ['--disable-gpu'] });
const { send, js } = page;
const exceptions = [];
const consoleErrors = [];
page.on((m) => {
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
  }
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable'); await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const Real = window.WebSocket;
    function Redirected(url, protocols) {
      const u = String(url);
      const local = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u);
      const target = local ? u : ${JSON.stringify(DEAD)};
      return protocols === undefined ? new Real(target) : new Real(target, protocols);
    }
    Redirected.prototype = Real.prototype;
    Object.assign(Redirected, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
    window.WebSocket = Redirected;
  })();
` });

const t = checker();
const waitFor = async (expr, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await js(`!!(${expr})`)) return true; await wait(250); }
  return false;
};
const LINK = `document.querySelector('[data-clip-open-other]')`;
const overflowFree = () => js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const SHOTS = process.env.SHOTS_DIR;
const shot = async (name) => {
  if (!SHOTS) return;
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const data = r.result?.data ?? r.data;
  if (data) writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'));
};
const open = async () => {
  await send('Page.navigate', { url: `${APP}/clip/${ID}` });
  if (!(await waitFor(`document.querySelector('[data-clip-page="${ID}"] h1')`, 45000))) return false;
  // PLAY FULL EPISODE shows once the episode resolved: the whole row has drawn.
  return waitFor(`document.querySelector('[data-clip-full]')`, 45000);
};
const rowFacts = () => js(`(() => {
  const a = ${LINK}; if (!a) return null; const r = a.getBoundingClientRect();
  const play = document.querySelector('[data-clip-play]'); const cells = [...play.parentElement.children];
  const rowBottom = Math.max(...cells.map((c) => c.getBoundingClientRect().bottom));
  return { text: a.innerText.trim(), href: a.getAttribute('href'), target: a.getAttribute('target'),
    w: Math.round(r.width), h: Math.round(r.height), inRow: cells.includes(a), under: r.top >= rowBottom,
    first: !!a.parentElement?.hasAttribute('data-clip-secondary') && a.parentElement.firstElementChild === a,
    left: Math.round(r.left) === Math.round(play.getBoundingClientRect().left),
    tops: [...new Set(cells.map((c) => Math.round(c.getBoundingClientRect().top)))],
    labels: cells.map((c) => c.innerText.trim()) };
})()`);

const widths = [
  ['phone', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true }],
  ['desktop', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }],
];
for (const [name, metrics] of widths) {
  console.log(`--- ${BMB ? 'default build' : 'Buddy build'}, ${metrics.width} x ${metrics.height} ---`);
  await send('Emulation.setDeviceMetricsOverride', metrics);
  t.ok('the clip page opens and its row draws', await open());
  t.equal('og:url is the clip\'s public Buddy address', await js(`document.querySelector('meta[property="og:url"]')?.content ?? null`), `${BUDDY}/clip/${ID}`);
  t.equal('...and there is no canonical tag', await js(`document.querySelectorAll('link[rel=canonical]').length`), 0);
  if (BMB) {
    await wait(1500);
    t.ok('no OPEN IN link on the default build', await js(`!${LINK}`));
  } else {
    const f = await rowFacts();
    t.ok('the OPEN IN link shows', !!f);
    t.equal('...reading Open in Boost Me Bitch', f?.text, 'Open in Boost Me Bitch');
    t.equal('...to the same clip on the original site', f?.href, `${BITCH}/clip/${ID}`);
    t.equal('...in the same tab', f?.target, null);
    const minH = metrics.mobile ? 44 : 24;
    t.ok(`...${minH} high and at least 24 wide`, f && f.h >= minH && f.w >= 24, JSON.stringify(f));
    t.ok('...first in the secondary row, under the button row, at its left edge', f && !f.inRow && f.first && f.under && f.left, JSON.stringify(f));
    if (metrics.width >= 1280) t.equal('the button row is on one line', f?.tops.length, 1);
    console.log(`      row: ${JSON.stringify(f?.labels)}`);
  }
  t.ok(`no sideways scroll at ${metrics.width} px`, await overflowFree());
  await shot(`clip-brand-${BMB ? 'bmb' : 'buddy'}-${name}`);
}
t.equal('no page exception', exceptions, []);
if (consoleErrors.length) console.log(`      console errors (not asserted): ${JSON.stringify(consoleErrors)}`);

await cleanup();
console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

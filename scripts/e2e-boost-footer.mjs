// The single boost sheet's footer (components/boost-modal/index.tsx) at phone
// widths, in EVERY state it has, measured in a real browser.
//
// THE REPORT. Chad, iPhone, beta, 2026-12-15: "The sending button there is off
// the screen. When it was just send it was fine, but when it turns to sending
// it goes off the screen." His screenshot: HIDE, CANCEL, ⚡4,217, and the
// yellow ⚡ SENDING button cut off past the sheet's right edge.
//
// THE CAUSE WAS NOT THE LABEL. "sending…" is SHORTER than "Send 100 sat". What
// changes on the press is the LEFT side: one CANCEL becomes HIDE + CANCEL
// (docs/money-boosts.md, "HIDE and CANCEL"), and the row could neither wrap
// nor shrink, so the extra button pushed SEND past the edge. A test that only
// swaps the label passes on the broken footer.
//
// WHAT IT PINS, at 320, 360, 390, 414 and 430 wide (mobile: true), with a
// balance of 123,456,789 sats (WebLN shows none before its first press):
//   - idle: CANCEL + SEND 100 SAT, SEND 100000 SAT, and "min N sats";
//   - running: HIDE + CANCEL + balance + SENDING…;
//   - stopping: HIDE + CANCELLING… + balance + SENDING…;
//   - done with unsent legs: CLOSE + RETRY N UNSENT;
//   - retrying: HIDE + CANCEL + RETRYING…;
//   - idle again with a 13,784-sat balance showing: CANCEL + balance + SEND
//     100 SAT, and from 390 px on ONE line — the wrap is for the states that
//     cannot fit, never the idle footer (Chad, iPhone, beta, 2026-12-16);
//   - idle with SEND 100000 SAT, with that balance and with 1,319,800: from
//     360 px CANCEL and SEND stay on ONE line, and the balance, when it does
//     not fit between them, goes on a line ABOVE SEND, never below it.
// In each: no element of the sheet scrolls sideways, the page does not either,
// every footer control lies inside the footer and the screen, is at least
// 24×24 (WCAG 2.5.8), and its label sits on ONE line.
//
// NOTHING IS PAID OR PUBLISHED. The wallet is a WebLN stand-in whose keysend
// NEVER ANSWERS until the script rejects it with "WebLN provider not found"
// (a cause `explainPaymentError` proves sent nothing, so RETRY is offered).
// The episode is Two For Tunestr's, whose every payee is a NODE, so every leg
// is a keysend to the stand-in. No leg pays, so no note is signed; the site
// signer routes are answered 503 by the script anyway, and Chrome resolves no
// host but this one.
//
//   npx next dev -p 5141 -H 127.0.0.1      # or a built server
//   APP_URL=http://127.0.0.1:5141 npm run e2e:boostfooter    # --headed to watch
//
// It needs the network on the SERVER side: the episode comes from Podcast
// Index through the app's routes.
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { existsSync, readFileSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const SHOW = 'fafd2bfc-98ac-5010-9fcb-7403abfd420a'; // Two For Tunestr — node payees only
const ITEM = 'f7cb78c5-c90b-4ace-a6a3-4b6ef01f9d9b'; // Open Range
const EPISODE_URL = `${APP}/?podcast=${SHOW}&episode=${encodeURIComponent(ITEM)}`;
const SIZES = [[320, 568], [360, 740], [390, 844], [414, 896], [430, 932]];
// From this width the idle footer — CANCEL, a 5-digit balance, ⚡ SEND 100 SAT —
// must sit on ONE line. It wrapped on Chad's 393 px iPhone (beta, 2026-12-16:
// "The cancel, your sat balance, and the boost button are all on different
// lines now"). Below it the wrap is the fallback, and only the
// on-screen checks apply.
const ONE_LINE_FROM = 390;
// From this width CANCEL and the widest SEND (100000 sats) fit one line, so
// they never part: when the row is short, the BALANCE yields. At 390 a 7-digit
// balance, or SEND 10000 SAT, used to drop balance and SEND under CANCEL.
const CANCEL_SEND_FROM = 360;
// The newest "What's new" entry, marked seen, or its dialog (ui-batch) opens
// over the page and takes the [role="dialog"] this script reads. main has none.
const WHATS_NEW = new URL('../lib/whats-new.ts', import.meta.url);
const WHATS_NEW_ID = existsSync(WHATS_NEW) ? (/id: '([^']+)'/.exec(readFileSync(WHATS_NEW, 'utf8'))?.[1] ?? '') : '';

await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Start a server and pass APP_URL.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const { page } = await launchChrome({
  name: 'boostfooter',
  args: ['--disable-gpu', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
});
const { send, js, until } = page;
const exceptions = [];
page.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') {
    exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300));
  }
});
await send('Page.enable');
await send('Runtime.enable');

// No site-signed note can go out, whatever the modal decides. And no leg may
// reach a Lightning address through the server: if the feed ever names one,
// `/api/lnurl` would ask its provider for an invoice and `/api/lightning/boostbox`
// would store a boost record. Both answer 503 here, and every request is counted.
const blocked = [];
await send('Fetch.enable', { patterns: ['*/api/nostr/site-*', '*/api/lnurl*', '*/api/lightning/*']
  .map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
page.on(async (m) => {
  if (m.method !== 'Fetch.requestPaused') return;
  blocked.push(m.params.request.url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]);
  await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 503, body: '' }).catch(() => {});
});

await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__pending = [];
  window.__asked = 0;
  window.__failAll = () => {
    const p = window.__pending; window.__pending = [];
    for (const r of p) r(new Error('WebLN provider not found'));
    return p.length;
  };
  window.webln = {
    enable: async () => {},
    isEnabled: async () => true,
    getInfo: async () => ({ node: { alias: 'e2e' }, methods: ['getInfo', 'getBalance', 'keysend'] }),
    getBalance: async () => ({ balance: window.__balance ?? 123456789 }),
    keysend: () => { window.__asked++; return new Promise((_, reject) => window.__pending.push(reject)); },
    sendPayment: async () => { throw new Error('WebLN provider not found'); },
    makeInvoice: async () => { throw new Error('WebLN provider not found'); },
  };
` });

// ---- helpers ----------------------------------------------------------------
const DIALOG = `document.querySelector('[role="dialog"]')`;
const FIELD = `${DIALOG}?.querySelector('input[inputmode="numeric"], input[type="number"]')`;
const buttonIn = (re) =>
  `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => ${re}.test(b.textContent.trim()))`;
// The sticky row that holds CANCEL / HIDE / CLOSE. Not the first sticky
// bottom-0 box: on ui-batch the sheet's "MORE ▾" cue is one too.
const FOOTER = `[...(${DIALOG}?.querySelectorAll('div') ?? [])].find((d) => d.classList.contains('sticky') && d.classList.contains('bottom-0') && d.querySelector(':scope > button.btn-ghost, :scope > div > button.btn-ghost'))`;

async function openEpisode() {
  await send('Page.navigate', { url: `${APP}/privacy` });
  await until('document.readyState === "complete"');
  await js(`localStorage.clear(); localStorage.setItem('bmb:rail_pref', 'webln');
    if (${JSON.stringify(WHATS_NEW_ID)}) localStorage.setItem('bmb:whats_new', ${JSON.stringify(WHATS_NEW_ID)});`);
  await send('Page.navigate', { url: EPISODE_URL });
  await until('document.readyState === "complete"');
  return until(`!!document.querySelector('button[aria-label="Boost this episode"]')`, 60000);
}
async function openBoost() {
  await js(`document.querySelector('button[aria-label="Boost this episode"]')?.click()`);
  // 45 s: on a cold dev server the sheet's first compile alone took over 15.
  const ok = await until(`!!(${FIELD})`, 45000);
  if (!ok) {
    console.log('         open dialogs:', await js(`JSON.stringify([...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText.replace(/\\s+/g, ' ').slice(0, 160)))`));
  }
  return ok;
}
async function type(text) {
  await js(`(() => { const f = ${FIELD}; f.blur(); f.focus(); f.select(); return 1; })()`);
  await wait(50);
  await send('Input.insertText', { text });
  await wait(250);
}
const press = (expr) => js(`(() => { const b = ${expr}; if (!b) return false; b.click(); return true; })()`);

/** One state of the footer: overflow anywhere in the sheet or page, and each
 *  footer control's box against the footer, the screen and 24×24. */
async function measure(label, expectText) {
  const m = JSON.parse(await js(`(() => {
    const d = ${DIALOG}; const f = ${FOOTER};
    if (!d || !f) return JSON.stringify({ missing: true });
    const de = document.documentElement;
    let sheet = 0; let sheetEl = '';
    for (const el of [d, ...d.querySelectorAll('*')]) {
      const cs = getComputedStyle(el);
      // Only a box that can SCROLL sideways: an sr-only or truncate span
      // clips its own text by design. A footer control the card clips is
      // caught below, by its box against the footer's.
      if (el !== d && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') continue;
      const over = el.scrollWidth - el.clientWidth;
      if (over > sheet) { sheet = over; sheetEl = el.tagName.toLowerCase() + '.' + String(el.className).trim().split(/\\s+/).slice(0, 6).join('.'); }
    }
    const fr = f.getBoundingClientRect();
    const lh = (el) => parseFloat(getComputedStyle(el).lineHeight) || 20;
    const controls = [...f.querySelectorAll('button, span.tabular-nums, span.text-muted')]
      .filter((el) => el.getClientRects().length)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const pad = el.tagName === 'BUTTON' ? parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom) + 2 : 0;
        return {
          text: el.textContent.trim().replace(/\\s+/g, ' '),
          button: el.tagName === 'BUTTON',
          l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height),
          inFooter: r.left >= fr.left - 0.5 && r.right <= fr.right + 0.5,
          onScreen: r.left >= -0.5 && r.right <= window.innerWidth + 0.5,
          oneLine: r.height - pad <= lh(el) * 1.5,
        };
      });
    return JSON.stringify({ page: de.scrollWidth - de.clientWidth, sheet, sheetEl, footerW: Math.round(fr.width), text: f.innerText.replace(/\\s+/g, ' '), controls });
  })()`));
  if (m.missing) return t.fail(`${label}: the sheet and its footer are open`);
  if (expectText) t.ok(`${label}: the footer shows ${expectText}`, new RegExp(expectText, 'i').test(m.text), m.text);
  t.ok(`${label}: nothing scrolls sideways (page ${m.page}, sheet ${m.sheet})`, m.page <= 0 && m.sheet <= 0, m.sheetEl);
  const bad = m.controls.filter((c) => !c.inFooter || !c.onScreen || !c.oneLine || (c.button && (c.w < 24 || c.h < 24)));
  t.ok(`${label}: every footer control is inside the sheet, on one line, 24×24+ [${m.controls.map((c) => c.text).join(' | ')}]`,
    m.controls.length > 0 && bad.length === 0, JSON.stringify({ footerW: m.footerW, bad }));
}

/** CANCEL and SEND on one line, and the balance between them or on a line
 *  above SEND. Asserted from CANCEL_SEND_FROM; logged below it. */
async function cancelAndSend(width, label) {
  const b = JSON.parse(await js(`JSON.stringify((() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right), cy: Math.round(r.top + r.height / 2) }; };
    return { cancel: box(${buttonIn(/^cancel$/i)}), send: box(${buttonIn(/^send \d+ sats?$/i)}), bal: box(${FOOTER}?.querySelector('span.tabular-nums')) };
  })())`));
  const { cancel, send: sendBox, bal } = b;
  const together = !!cancel && !!sendBox && Math.abs(cancel.cy - sendBox.cy) <= 2;
  const sameLine = !!bal && !!sendBox && Math.abs(bal.cy - sendBox.cy) <= 2;
  const balanceOk = !!bal && !!sendBox && !!cancel && (sameLine
    ? bal.l >= cancel.r && bal.r <= sendBox.l
    : bal.b <= sendBox.t && bal.r <= sendBox.r);
  if (width >= CANCEL_SEND_FROM) {
    t.ok(`${label}: CANCEL and SEND share one line`, together, JSON.stringify(b));
    t.ok(`${label}: the balance sits between them, or on a line above SEND (${sameLine ? 'between' : 'above'})`, balanceOk, JSON.stringify(b));
  } else {
    console.log(`         ${label}: ${together ? 'CANCEL and SEND on one line' : 'SEND under CANCEL (allowed below ' + CANCEL_SEND_FROM + ' px)'} ${JSON.stringify(b)}`);
  }
}

for (const [width, height] of SIZES) {
  section(`${width} x ${height}`);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  t.ok(`${width}px: the episode offers BOOST`, await openEpisode());
  t.ok(`${width}px: the sheet opens`, await openBoost());
  await until(`/123,456,789/.test(${FOOTER}?.innerText ?? '')`, 15000);

  await type('1');
  await measure(`${width}px idle, under the minimum`, 'min \\d+ sats');
  await type('100000');
  await measure(`${width}px idle, 100000`, 'send 100000 sat');
  await type('100');
  await measure(`${width}px idle, 100`, 'send 100 sat');

  await until(`!!(${buttonIn(/^send 100 sats?$/i)}) && !(${buttonIn(/^send 100 sats?$/i)}).disabled`, 20000);
  await press(buttonIn(/^send 100 sats?$/i));
  t.ok(`${width}px: the press goes to the wallet, which holds it`,
    await until(`window.__asked > 0 && /sending/i.test(${FOOTER}?.innerText ?? '')`, 20000));
  await measure(`${width}px running`, 'hide.*cancel.*sending');

  await press(buttonIn(/^cancel$/i));
  await until(`/cancelling/i.test(${FOOTER}?.innerText ?? '')`, 5000);
  await measure(`${width}px stopping`, 'hide.*cancelling.*sending');

  await js('window.__failAll()');
  t.ok(`${width}px: the held legs fail, and RETRY is offered`,
    await until(`!!(${buttonIn(/^retry \d+ unsent$/i)})`, 20000));
  await measure(`${width}px done`, 'close.*retry \\d+ unsent');

  await press(buttonIn(/^retry \d+ unsent$/i));
  await until(`/retrying/i.test(${FOOTER}?.innerText ?? '')`, 20000);
  await measure(`${width}px retrying`, 'hide.*cancel.*retrying');
  await js('window.__failAll()');
  await until(`!/retrying/i.test(${FOOTER}?.innerText ?? '')`, 20000);

  // IDLE WITH THE BALANCE SHOWING, which is how a phone with a wallet opens
  // the sheet. WebLN reads a balance only once `enable()` has run, and that
  // happened at the press above, so the sheet opened again on this page shows
  // it. A realistic balance this time: 123,456,789 never fits one line.
  // The retry's legs go out one after another, so fail each one the wallet
  // is handed until none is left, then CLOSE.
  for (let i = 0; i < 60 && (await js(`/retrying/i.test(${FOOTER}?.innerText ?? '')`)); i++) {
    await js('window.__failAll()');
    await wait(250);
  }
  await press(buttonIn(/^close$/i));
  t.ok(`${width}px: the sheet closes`, await until(`!(${DIALOG})`, 10000));
  await js('window.__balance = 13784');
  t.ok(`${width}px: the sheet opens again`, await openBoost());
  t.ok(`${width}px: the idle footer shows the balance`, await until(`/13,784/.test(${FOOTER}?.innerText ?? '')`, 15000));
  await type('100');
  await measure(`${width}px idle with a balance`, 'cancel.*13,784.*send 100 sat');
  const tops = JSON.parse(await js(`JSON.stringify([...(${FOOTER}?.querySelectorAll('button, span.tabular-nums') ?? [])]
    .filter((el) => el.getClientRects().length).map((el) => { const r = el.getBoundingClientRect(); return [el.textContent.trim(), Math.round(r.top + r.height / 2)]; }))`));
  const oneLine = tops.length === 3 && /^cancel$/i.test(tops[0][0]) && /13,784/.test(tops[1][0])
    && /^send 100 sats?$/i.test(tops[2][0]) && tops.every(([, y]) => Math.abs(y - tops[0][1]) <= 2);
  if (width >= ONE_LINE_FROM) {
    t.ok(`${width}px idle: CANCEL, the balance and SEND share one line`, oneLine, JSON.stringify(tops));
  } else {
    console.log(`         ${width}px idle: ${oneLine ? 'one line' : 'wraps (allowed below ' + ONE_LINE_FROM + ' px)'} ${JSON.stringify(tops)}`);
  }
  await type('100000');
  await measure(`${width}px idle with a balance, 100000`, 'cancel.*13,784.*send 100000 sat');
  await cancelAndSend(width, `${width}px idle, 100000, a 5-digit balance`);
  await press(buttonIn(/^cancel$/i));
  t.ok(`${width}px: the sheet closes`, await until(`!(${DIALOG})`, 10000));

  // A 7-digit balance: at 390 px it did not fit beside SEND 100 SAT either,
  // and dropped balance and SEND under CANCEL.
  await js('window.__balance = 1319800');
  t.ok(`${width}px: the sheet opens with a 7-digit balance`, await openBoost());
  t.ok(`${width}px: the idle footer shows it`, await until(`/1,319,800/.test(${FOOTER}?.innerText ?? '')`, 15000));
  await type('100');
  await measure(`${width}px idle, 7-digit balance, 100`, 'cancel.*1,319,800.*send 100 sat');
  await cancelAndSend(width, `${width}px idle, 100, a 7-digit balance`);
  await type('100000');
  await measure(`${width}px idle, 7-digit balance, 100000`, 'cancel.*1,319,800.*send 100000 sat');
  await cancelAndSend(width, `${width}px idle, 100000, a 7-digit balance`);
  await press(buttonIn(/^cancel$/i));
  await until(`!(${DIALOG})`, 10000);
  await js('delete window.__balance');
}
await send('Emulation.clearDeviceMetricsOverride');

section('Page health');
t.equal('no page exceptions', exceptions, []);
// Every leg is a keysend to the stand-in. A request here means the feed now
// names a payee this script did not expect: read it before trusting the run.
t.equal('no leg asked the server for an invoice, a boost record or a site note', blocked, []);

console.log(`\n${t.count - t.fails}/${t.count} passed`);
await exit(t.fails ? 1 : 0);

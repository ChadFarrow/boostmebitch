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
// THE BALANCE HAS ONE FIXED PLACE (Chad, iPhone, beta, 2026-12-16). It shared
// the footer with CANCEL and SEND, and the row broke in two ("The cancel, your
// sat balance, and the boost button are all on different lines now"); making
// it yield to SEND was turned down too ("Could we move the balance somewhere
// else so it doesn't need to be moved?"; "what if we move the balance next to
// 'amount to send' … above the box where you enter the amount"). So it is on
// the field's label line, and the footer is buttons only.
//
// WHAT IT PINS, at 320, 360, 390, 414 and 430 wide (mobile: true):
//   - every footer state: idle under the minimum, idle at SEND 100000 and 100
//     SAT, running (HIDE + CANCEL + SENDING…), stopping (HIDE + CANCELLING…),
//     done with unsent legs (CLOSE + RETRY N UNSENT), retrying. In each: no
//     element of the sheet scrolls sideways, the page does not either, every
//     footer control lies inside the footer and the screen, is at least 24×24
//     (WCAG 2.5.8), its label sits on ONE line, and the footer holds BUTTONS
//     ONLY — no balance, no "min N sats" (the field's hint says the minimum,
//     in colour while the amount is under it);
//   - the sheet opened again with a balance of 13,784, 1,319,800 and
//     123,456,789 sats (WebLN reads none before its first press, so the first
//     open has none): the balance is on the "Amount to send" line and nowhere
//     in the footer, on one line inside the sheet, BESIDE the label from 360
//     px; the field is where it was with NO balance (the balance arrives after
//     the wallet answers, and the field must not move under a finger), also
//     at SEND 100000 SAT and while sending; and from 360 px CANCEL and SEND
//     share one line, at SEND 100 and 100000 SAT.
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
// From this width CANCEL and the widest SEND (100000 sats) share one line, and
// the balance sits BESIDE the "Amount to send" label even at 123,456,789. At
// 320 the row and the label line may wrap; only the on-screen checks apply.
const ONE_LINE_FROM = 360;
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
  // The picked wallet: a present extension is no wallet until a press picks it (Chad, 2026-12-17).
  try { localStorage.setItem('bmb:webln_picked', 'balance'); } catch {}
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

// The field's label line (`<AmountInput>`'s first row) and the balance on it.
const AMOUNT_LINE = `${FIELD}?.previousElementSibling`;
const BALANCE = `${AMOUNT_LINE}?.querySelector('span.tabular-nums')`;
const fieldTop = () => js(`(() => { const f = ${FIELD}; return f ? Math.round(f.getBoundingClientRect().top * 10) / 10 : null; })()`);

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
  const notButtons = m.controls.filter((c) => !c.button);
  t.ok(`${label}: the footer holds buttons only — no balance, no "min" chip`, notButtons.length === 0 && !/min \d+ sats|⚡\s*[\d,]+/i.test(m.text), JSON.stringify({ text: m.text, notButtons }));
  t.ok(`${label}: nothing scrolls sideways (page ${m.page}, sheet ${m.sheet})`, m.page <= 0 && m.sheet <= 0, m.sheetEl);
  const bad = m.controls.filter((c) => !c.inFooter || !c.onScreen || !c.oneLine || (c.button && (c.w < 24 || c.h < 24)));
  t.ok(`${label}: every footer control is inside the sheet, on one line, 24×24+ [${m.controls.map((c) => c.text).join(' | ')}]`,
    m.controls.length > 0 && bad.length === 0, JSON.stringify({ footerW: m.footerW, bad }));
}

/** CANCEL and SEND on one line. Asserted from ONE_LINE_FROM; logged below it. */
async function cancelAndSend(width, label) {
  const b = JSON.parse(await js(`JSON.stringify((() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), cy: Math.round(r.top + r.height / 2) }; };
    return { cancel: box(${buttonIn(/^cancel$/i)}), send: box(${buttonIn(/^send [\d,]+ sats?$/i)}) };
  })())`));
  const together = !!b.cancel && !!b.send && Math.abs(b.cancel.cy - b.send.cy) <= 2 && b.cancel.r < b.send.l;
  if (width >= ONE_LINE_FROM) t.ok(`${label}: CANCEL and SEND share one line`, together, JSON.stringify(b));
  else console.log(`         ${label}: ${together ? 'CANCEL and SEND on one line' : 'SEND under CANCEL (allowed below ' + ONE_LINE_FROM + ' px)'} ${JSON.stringify(b)}`);
}

/** The balance's one place: on the "Amount to send" line, never in the footer,
 *  on one line inside the sheet, beside the label from ONE_LINE_FROM, and the
 *  field exactly where it was with no balance at all. */
async function balancePlace(width, label, digits, top0) {
  const b = JSON.parse(await js(`JSON.stringify((() => {
    const d = ${DIALOG}; const bal = ${BALANCE}; const lab = ${AMOUNT_LINE}?.querySelector('label'); const f = ${FIELD};
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, h: r.height, cy: r.top + r.height / 2 }; };
    return { dialog: box(d), bal: box(bal), balText: bal?.textContent ?? '', label: box(lab), field: box(f),
      lh: bal ? parseFloat(getComputedStyle(bal).lineHeight) || 16 : 16, footer: (${FOOTER})?.innerText ?? '' };
  })())`));
  const round = (o) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)]));
  const shown = { bal: round(b.bal), label: round(b.label), field: round(b.field), top0 };
  t.ok(`${label}: the balance (${digits}) is on the "Amount to send" line`, b.balText.includes(digits), b.balText);
  t.ok(`${label}: and nowhere in the footer`, !b.footer.includes(digits), b.footer);
  t.ok(`${label}: on one line, inside the sheet`, !!b.bal && !!b.dialog && b.bal.h <= b.lh * 1.5
    && b.bal.l >= b.dialog.l - 0.5 && b.bal.r <= b.dialog.r + 0.5, JSON.stringify(shown));
  const beside = !!b.bal && !!b.label && Math.abs(b.bal.cy - b.label.cy) <= 3 && b.bal.l >= b.label.r;
  const still = !!b.field && Math.abs(b.field.t - top0) <= 0.5;
  if (width >= ONE_LINE_FROM) {
    t.ok(`${label}: beside the label, at the right`, beside, JSON.stringify(shown));
    t.ok(`${label}: the field has not moved (top ${shown.field?.t} vs ${top0} with no balance)`, still, JSON.stringify(shown));
  } else {
    console.log(`         ${label}: ${beside ? 'beside the label' : 'under the label (allowed below ' + ONE_LINE_FROM + ' px)'}; field ${still ? 'still' : 'moved'} ${JSON.stringify(shown)}`);
  }
}

for (const [width, height] of SIZES) {
  section(`${width} x ${height}`);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: true });
  t.ok(`${width}px: the episode offers BOOST`, await openEpisode());
  t.ok(`${width}px: the sheet opens`, await openBoost());
  // The first open has NO balance: WebLN reads one only after `enable()`,
  // which the press below makes. Where the field sits now is where it must
  // stay once a balance arrives.
  t.ok(`${width}px: the first open shows no balance yet`, !(await js(`!!(${BALANCE})`)));
  await type('100');
  const top0 = await fieldTop();

  await type('1');
  await measure(`${width}px idle, under the minimum`, 'cancel.*send 1 sat');
  t.ok(`${width}px: under the minimum, the field's hint says so in colour`,
    await js(`!!document.getElementById(${FIELD}?.getAttribute('aria-describedby') ?? '')?.classList.contains('text-nostr')`));
  await type('100000');
  await measure(`${width}px idle, 100000`, 'send 100,000 sats');
  await type('100');
  await measure(`${width}px idle, 100`, 'send 100 sat');
  t.ok(`${width}px: at 100 the hint is plain again`,
    await js(`!!document.getElementById(${FIELD}?.getAttribute('aria-describedby') ?? '')?.classList.contains('text-muted')`));

  await until(`!!(${buttonIn(/^send 100 sats?$/i)}) && !(${buttonIn(/^send 100 sats?$/i)}).disabled`, 20000);
  await press(buttonIn(/^send 100 sats?$/i));
  t.ok(`${width}px: the press goes to the wallet, which holds it`,
    await until(`window.__asked > 0 && /sending/i.test(${FOOTER}?.innerText ?? '')`, 20000));
  await measure(`${width}px running`, 'hide.*cancel.*sending');
  // The press ran `enable()`, so a balance may arrive now, mid-send.
  await wait(1500);
  t.ok(`${width}px running: the field has not moved`, Math.abs((await fieldTop()) - top0) <= 0.5 || width < ONE_LINE_FROM,
    JSON.stringify({ now: await fieldTop(), top0 }));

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
  // The retry's legs go out one after another, so fail each one the wallet
  // is handed until none is left, then CLOSE.
  for (let i = 0; i < 60 && (await js(`/retrying/i.test(${FOOTER}?.innerText ?? '')`)); i++) {
    await js('window.__failAll()');
    await wait(250);
  }
  await press(buttonIn(/^close$/i));
  t.ok(`${width}px: the sheet closes`, await until(`!(${DIALOG})`, 10000));

  // OPENED AGAIN WITH A BALANCE, which is how a phone with a wallet opens the
  // sheet: a 5-digit one (Chad's 06:25 screenshot had ⚡13,198), a 7-digit
  // one, and one that never fitted the old footer at all.
  for (const [balance, digits] of [[13784, '13,784'], [1319800, '1,319,800'], [123456789, '123,456,789']]) {
    await js(`window.__balance = ${balance}`);
    t.ok(`${width}px: the sheet opens with a ${digits}-sat balance`, await openBoost());
    t.ok(`${width}px: the balance arrives on the "Amount to send" line`, await until(`(${BALANCE})?.textContent.includes(${JSON.stringify(digits)})`, 15000));
    await type('100');
    await measure(`${width}px idle, ${digits}, 100`, '^cancel.*send 100 sats$');
    await cancelAndSend(width, `${width}px idle, ${digits}, 100`);
    await balancePlace(width, `${width}px idle, ${digits}, 100`, digits, top0);
    await type('100000');
    await measure(`${width}px idle, ${digits}, 100000`, '^cancel.*send 100,000 sats$');
    await cancelAndSend(width, `${width}px idle, ${digits}, 100000`);
    await balancePlace(width, `${width}px idle, ${digits}, 100000`, digits, top0);
    await press(buttonIn(/^cancel$/i));
    t.ok(`${width}px: the sheet closes`, await until(`!(${DIALOG})`, 10000));
  }

  // While sending, with the balance showing: still on its line, the field
  // still where it was.
  await js('window.__balance = 13784');
  t.ok(`${width}px: the sheet opens to send with a balance`, await openBoost());
  await until(`(${BALANCE})?.textContent.includes('13,784')`, 15000);
  await type('100');
  await until(`!!(${buttonIn(/^send 100 sats?$/i)}) && !(${buttonIn(/^send 100 sats?$/i)}).disabled`, 20000);
  await press(buttonIn(/^send 100 sats?$/i));
  await until(`/sending/i.test(${FOOTER}?.innerText ?? '')`, 20000);
  await measure(`${width}px running, with a balance`, '^hide.*cancel.*sending');
  await balancePlace(width, `${width}px running, 13,784`, '13,784', top0);
  await press(buttonIn(/^cancel$/i));
  for (let i = 0; i < 60 && (await js(`!!(${DIALOG}) && !${buttonIn(/^close$/i)}`)); i++) {
    await js('window.__failAll()');
    await wait(250);
  }
  await press(buttonIn(/^close$/i));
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

// The safety advice of #877 on the three screens where this origin takes a
// secret: the Google panel (a key and a wallet seed made in this browser), the
// iOS app's "Paste your nsec" view, and the NWC connect form (a spending
// string). Each says what keeps a larger balance safer, at desktop and at
// phone width, inside the window, with no sideways scroll.
//
// Usage:
//   npm run dev -- -p 5123                              # in another terminal
//   APP_URL=http://127.0.0.1:5123 npm run e2e:signeradvice
//   SHOTS=<folder> also saves <screen>-phone.png and <screen>-desktop.png.
//
// Nothing is signed or paid: no key is pasted, no wallet is connected.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://127.0.0.1:3000'); // APP_URL overrides it, on this machine only
await requireApp(APP, `Nothing is serving ${APP}. Start it with \`npm run dev\` in another terminal.`);
const SHOTS = process.env.SHOTS ?? '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const t = checker();

const browser = await launchChrome({ name: 'signer-advice', args: ['--disable-gpu'] });
const { page } = browser;
const { send, until } = page;
const js = page.jsOrThrow;
await send('Page.enable');
await send('Runtime.enable');

const VIEWPORTS = {
  desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  phone: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true },
};
let iosScript = null;
async function fresh(size, { ios = false } = {}) {
  await send('Emulation.setDeviceMetricsOverride', VIEWPORTS[size]);
  if (iosScript) { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: iosScript }); iosScript = null; }
  if (ios) {
    // Only the iOS app offers the pasted key (e2e:accountswitch does the same).
    iosScript = (await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.Capacitor = { getPlatform: () => 'ios', isNativePlatform: () => true };` })).result.identifier;
  }
  await send('Page.navigate', { url: `${APP}/manifest.json` });
  await until('document.readyState === "complete"');
  await js(`(() => { localStorage.clear(); sessionStorage.clear(); return 1; })()`);
  await send('Page.navigate', { url: `${APP}/` });
  await until(`document.readyState === 'complete' && !!document.querySelector('header')`, 45000);
  await wait(2500); // a press before React is ready goes nowhere
}
const signInBtn = `[...document.querySelectorAll('header button')].find((b) => /^SIGN IN/i.test(b.textContent.trim()))`;
const menuItem = (text) => `[...document.querySelectorAll('[role="menuitem"], button')].find((b) => b.textContent.includes(${JSON.stringify(text)}))`;
async function press(expr, ms = 8000) {
  const ok = await until(`!!(${expr})`, ms);
  if (ok) await js(`(${expr}).click(), 1`);
  return ok;
}
const DIALOG = `document.querySelector('[role="dialog"]')`;

/** Where `text` sits: inside the dialog, its box fully inside the viewport once scrolled to, and no sideways scroll. */
const measure = (text) => js(`(() => {
  const d = ${DIALOG};
  if (!d) return JSON.stringify({ dialog: false });
  // The deepest element that holds the whole line: its ancestors match too and come first.
  const el = [...d.querySelectorAll('p, div')].filter((n) => n.textContent.replace(/\\s+/g, ' ').includes(${JSON.stringify(text)})).pop();
  if (!el) return JSON.stringify({ dialog: true, found: false });
  el.scrollIntoView({ block: 'nearest' });
  const r = el.getBoundingClientRect();
  const doc = document.documentElement;
  return JSON.stringify({
    dialog: true, found: true,
    inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
    fontPx: parseFloat(getComputedStyle(el).fontSize),
    overflowX: doc.scrollWidth > doc.clientWidth || d.scrollWidth > d.clientWidth,
    links: [...el.querySelectorAll('a')].map((a) => [a.textContent.trim(), a.getAttribute('href'), a.target, a.rel].join(' ')),
  });
})()`).then(JSON.parse);
async function shot(name) {
  if (!SHOTS) return;
  const { data } = (await send('Page.captureScreenshot', { format: 'png' })).result;
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, 'base64'));
}
function judge(label, m) {
  t.ok(`${label}: the advice is in the window, on screen, with no sideways scroll`, m.found && m.inView && !m.overflowX, JSON.stringify(m));
}

const GOOGLE = 'For a larger balance, a signer app is safer: it keeps your key off this site. Sidecar on desktop, Clave on iPhone, Amber on Android.';
const NSEC = 'For a larger balance, Clave is safer: it keeps your key out of this app.';
const NWC = 'Give this connection a budget in your wallet first (Alby Hub can), so it can never spend more than you choose.';

for (const size of ['desktop', 'phone']) {
  console.log(`--- ${size} ---`);

  // The Google panel: the header menu's row opens it.
  await fresh(size);
  const googleOpened = (await press(signInBtn)) && (await press(menuItem('Continue with Google'))) && (await until(`!!${DIALOG}`, 5000));
  t.ok(`${size}: Continue with Google opens its panel`, googleOpened);
  await wait(600);
  const g = await measure(GOOGLE);
  judge(`${size}, Google panel`, g);
  t.equal(`${size}: each signer name in the Google line links to its app, in a new tab`, g.links, [
    'Sidecar https://github.com/dmnyc/sidecar _blank noopener noreferrer',
    'Clave https://github.com/DocNR/clave _blank noopener noreferrer',
    'Amber https://github.com/greenart7c3/Amber _blank noopener noreferrer',
  ]);
  await shot(`google-${size}`);

  // The NWC form: SIGN IN → Connect wallet → the NWC row.
  await fresh(size);
  const walletRow = `[...document.querySelectorAll('button')].find((b) => [...b.querySelectorAll('span')].some((x) => x.textContent.trim() === 'Connect wallet'))`;
  const nwcRow = `[...(${DIALOG}?.querySelectorAll('button.card') ?? [])].find((b) => (b.querySelector('.text-sm')?.textContent ?? '').includes('NWC'))`;
  const nwcOpened = (await press(signInBtn)) && (await press(walletRow)) && (await press(nwcRow))
    && (await until(`!!document.querySelector('input[aria-label^="NWC connection string"]')`, 5000));
  t.ok(`${size}: the NWC connect form opens`, nwcOpened);
  await wait(600);
  judge(`${size}, NWC form`, await measure(NWC));
  t.ok(`${size}: the budget advice comes before the field`, await js(`(() => {
    const field = document.querySelector('input[aria-label^="NWC connection string"]');
    const advice = [...${DIALOG}.querySelectorAll('div')].find((n) => n.children.length === 0 && n.textContent.includes('Give this connection a budget'));
    return !!field && !!advice && !!(advice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING);
  })()`));
  await shot(`nwc-${size}`);

  // The iOS app's pasted key: SIGN IN → Sign in with Nostr → Paste your nsec.
  await fresh(size, { ios: true });
  const pasteRow = `[...(${DIALOG}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.includes('Paste your nsec'))`;
  const nsecOpened = (await press(signInBtn)) && (await press(menuItem('Sign in with Nostr'))) && (await press(pasteRow))
    && (await until(`!!document.querySelector('input[aria-label="nsec"]')`, 5000));
  t.ok(`${size}: the iOS app's Paste your nsec view opens`, nsecOpened);
  await wait(600);
  const n = await measure(NSEC);
  judge(`${size}, nsec view`, n);
  t.equal(`${size}: Clave in the nsec line links to its app, in a new tab`, n.links, ['Clave https://github.com/DocNR/clave _blank noopener noreferrer']);
  await shot(`nsec-${size}`);
}

await browser.close();
console.log(`\n${t.fails ? `${t.fails} of ${t.count} check(s) FAILED.` : `All ${t.count} checks passed.`}`);
await exit(t.fails ? 1 : 0);

// A WINDOW THAT ASKS BEFORE IT CLOSES, AND THE BACK BUTTON (components/use-modal-history.ts, rule 4).
//
//   npm run e2e -- only askback,askbackwebkit      # Chrome, and Playwright's WebKit
//
// REPORTED (Chad, 2026-12-29): "Fix that discard this clip bug". Back in the clip maker asked "Discard
// this clip?"; "Keep editing" closed the question, and the same question came again, without end. Back
// had stepped off the clip maker's own history entry, and nothing put it back.
//
// WHAT IT PINS, on a phone page (390 x 844), on an invented episode with a transcript:
//   1. Back asks once. "Keep editing" keeps the sheet with what was typed, the focus is in the sheet
//      again, and no second question comes. Three times in a row.
//   2. Back while the question is open is "Keep editing", and the Back after it asks once.
//   3. Cancel, Escape and a press beside the sheet ask once too, as they did, and so does the Back after each.
//   4. The transcript view: Back shows the form with no question, also after a "Keep editing".
//   5. Discard after a Back closes the sheet; the page and the player under it stay where they were, and
//      the next Back closes the player and no more. A sheet with nothing changed closes with no question.
//
// BACK IS THE BROWSER'S OWN in Chrome (`Page.navigateToHistoryEntry`) and `page.goBack()` in WebKit. Not
// here: the swipe from the left edge of an iPhone (no driver makes one; it is a Back to the page), a real
// phone, and the "Clip saved" window, which Back leaves alone while it holds a video (`e2e:clipvideo` 1).
import { MINI_BAR, SEEN_WHATS_NEW, checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';
import { LONG_SHOW, fixedMedia, itemOf } from './fixed-feeds.mjs';
import { localAppUrl } from './local-target.mjs';

const APP = localAppUrl('http://localhost:3123');
const WEBKIT = process.argv.includes('--webkit');
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}. Run it with \`npm run e2e -- only askback\`.`);

const t = checker();
const section = (s) => console.log(`\n${s}`);
const media = await fixedMedia();
const exceptions = [];

/** The few things that the steps need, in each browser: `js`, `go`, `back`, `tap` (a real one), `key`. */
async function chrome() {
  const { page } = await launchChrome({ name: 'askback', autoplay: true, args: ['--disable-gpu', ...media.args] });
  const { send, js } = page;
  page.on((m) => { if (m.method === 'Runtime.exceptionThrown') exceptions.push((m.params.exceptionDetails?.exception?.description ?? 'exception').slice(0, 300)); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEEN_WHATS_NEW });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  return {
    js, go: (url) => send('Page.navigate', { url }), close: async () => {},
    back: async () => { const h = (await send('Page.getNavigationHistory')).result; await send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id }); },
    /** How many steps of Back there are. */
    depth: async () => (await send('Page.getNavigationHistory')).result.currentIndex,
    tap: async (x, y) => { for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); },
    escape: async () => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); },
  };
}
async function webkit() {
  const { launchWebKit, webkitHere } = await import('./webkit.mjs');
  if (!webkitHere()) { console.error('playwright-core and its WebKit are needed'); await exit(2); }
  const { browser, page } = await launchWebKit();
  // Not the app's: a page that is left ends its own reads ahead, and the fence sends every relay socket to the closed port 9.
  page.on('pageerror', (e) => { if (!/due to access control checks|WebSocket port 9 blocked/.test(String(e))) exceptions.push(String(e).slice(0, 300)); });
  await page.addInitScript(SEEN_WHATS_NEW);
  return {
    js: (expr) => page.evaluate(expr).catch(() => null), go: (url) => page.goto(url), close: () => browser.close(),
    // It waits for a load that a step inside one page never has.
    back: async () => { await page.goBack({ timeout: 1500 }).catch(() => {}); },
    depth: async () => null,
    tap: (x, y) => page.mouse.click(x, y),
    escape: () => page.keyboard.press('Escape'),
  };
}
const { js, go, close, back, depth, tap: tapAt, escape } = await (WEBKIT ? webkit() : chrome());
/** Not Playwright's own wait: it needs `eval`, which the app's rules for scripts refuse. */
const until = async (expr, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await js(expr)) return true; await wait(100); } return false; };
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
const tap = async (find) => {
  const at = await js(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  if (!at) return false;
  await tapAt(...at);
  return true;
};
const type = (sel, v) => js(`(() => { const i = ${q(sel)}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const button = (words) => `[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;

const KEEP = button('Keep editing');
const SHEET = q('[data-clip-sheet]');
/** A closed player stays in the page, hidden. */
const PLAYER = `(() => { const x = document.querySelector('[aria-label="Close fullscreen player"]'); return !!x && getComputedStyle(x).visibility !== 'hidden'; })()`;
/** Each question that came on the screen since the last look, counted as it opens. */
const COUNT = `(() => { window.__asked = 0; let open = false; new MutationObserver(() => { const now = !!(${KEEP}); if (now && !open) window.__asked++; open = now; }).observe(document.body, { subtree: true, childList: true }); window.__same = 'yes'; return true; })()`;
const asked = async () => js(`(() => { const n = window.__asked; window.__asked = 0; return n; })()`);
const place = async () => ({ at: await js('location.href'), steps: await depth(), sameDocument: await js('window.__same') === 'yes' });
const form = () => js(`(() => { const v = (s) => document.querySelector(s)?.value ?? null; return ${SHEET} ? [v('[data-clip-title]'), v('[data-clip-name]'), v('[data-clip-value=start]'), v('[data-clip-value=end]')] : null; })()`);
/** Longer than any step here takes, so that a question too many has come. */
const SETTLE = 900;

/** One press that asks. Then "Keep editing": the sheet stands as before, and nothing asks again. */
async function asksOnce(name, press, keep = () => tap(KEEP)) {
  const before = { form: await form(), ...(await place()) };
  // Nothing after this says more, and each step would wait for its whole time.
  if (!before.form) { t.ok(`${name}: the sheet is there to ask`, false, before.at); await end(); }
  await asked();
  await press();
  const came = await until(`!!(${KEEP})`, 4000);
  await wait(SETTLE);
  t.ok(`${name}: one question`, came && await asked() === 1);
  await keep();
  await until(`!(${KEEP})`, 4000);
  await wait(SETTLE);
  t.equal('...then "Keep editing": no second question, and the sheet as before, on the same page',
    { again: await asked(), open: await js(`!!(${KEEP})`), form: await form(), ...(await place()) }, { again: 0, open: false, ...before });
  t.ok('...and the focus is in the sheet', await js(`!!document.activeElement?.closest('[role=dialog]')?.contains(${SHEET})`), await js(`document.activeElement?.outerHTML.slice(0, 120)`));
}

async function end() {
  console.log(`\n${t.count - t.fails}/${t.count} passed`);
  await close();
  media.close();
  await exit(t.fails ? 1 : 0);
}

const PLAY = `[...document.querySelectorAll('button')].find((b) => /^▶ (PLAY|RESUME)/.test(b.textContent.trim()))`;
const EPISODE = itemOf(LONG_SHOW, 'An Evening With Captions');
async function openSheet() {
  await tap(q('button[aria-label="More actions for this episode"]'));
  await until(`!!${q('[data-clip-tile]')}`, 5000);
  await tap(q('[data-clip-tile]'));
  return until(`!!${SHEET}`, 5000);
}

section(`The clip maker over the full player${WEBKIT ? ', in WebKit' : ''}`);
await go(`${APP}/privacy`);
await wait(500);
await go(`${APP}/?podcast=${LONG_SHOW.guid}&episode=${encodeURIComponent(EPISODE.guid)}`);
t.ok('the episode has PLAY', await until(`!!(${PLAY})`, 30000));
await wait(800);
await js(COUNT);
const page0 = await place();
await tap(PLAY);
await until(`!!${q(MINI_BAR)}`, 20000);
await wait(800);
await js(`${q(MINI_BAR)}.click()`);
t.ok('the full player opens', await until(PLAYER, 5000));
await wait(600);
const player0 = await place();
t.ok('the clip maker opens', await openSheet());
t.ok('...with a transcript', await until(`!!${q('[data-clip-lines-open]')}`, 20000));
await type('[data-clip-title]', 'the best bit');
await type('[data-clip-name]', 'a guest');
await wait(200);

section('1. Back asks once, each time');
for (const n of ['first', 'second', 'third']) await asksOnce(`the ${n} Back`, back);

section('2. Back while the question is open');
await asksOnce('Back', back, back);
await asksOnce('Back after it', back);

section('3. Cancel, Escape and a press beside the sheet, and the Back after each');
await asksOnce('Cancel', () => tap(q('[data-clip-cancel]')));
await asksOnce('...the Back after it', back);
await asksOnce('Escape', escape, escape);
await asksOnce('...the Back after it', back);
// The narrow gap at the left of the sheet.
await asksOnce('a press beside the sheet', () => tapAt(5, 400));
await asksOnce('...the Back after it', back);
await asksOnce('Cancel, with Back as the answer', () => tap(q('[data-clip-cancel]')), back);
await asksOnce('...the Back after it', back);

section('4. The transcript view');
for (const n of ['once', 'twice']) {
  await tap(q('[data-clip-lines-open]'));
  t.ok(`the transcript view opens (${n})`, await until(`!!${q('[data-clip-lines-back]')}`, 4000));
  await wait(300);
  await asked();
  await back();
  t.ok('...Back shows the form', await until(`!!${q('[data-clip-lines-open]')}`, 4000));
  await wait(SETTLE);
  t.equal('...with no question', [await asked(), (await form())?.[0]], [0, 'the best bit']);
  await asksOnce('...the next Back', back);
}

section('5. Discard after a Back, and a sheet with nothing to lose');
await back();
await until(`!!(${KEEP})`, 4000);
await wait(300);
await tap(button('Discard'));
t.ok('Discard closes the sheet', await until(`!${SHEET}`, 4000));
await wait(SETTLE);
t.equal('...the player is still open, and the page stayed where it was', { player: await js(PLAYER), ...(await place()) }, { player: true, ...player0 });
await openSheet();
await wait(400);
await asked();
await back();
t.ok('a new sheet with nothing changed: Back closes it', await until(`!${SHEET}`, 4000));
await wait(SETTLE);
t.equal('...with no question, over the same player', { asked: await asked(), player: await js(PLAYER), ...(await place()) }, { asked: 0, player: true, ...player0 });
await openSheet();
await type('[data-clip-title]', 'gone again');
await wait(200);
await asksOnce('a third sheet, Back', back);
await tap(q('[data-clip-cancel]'));
await until(`!!(${KEEP})`, 4000);
await wait(300);
await tap(button('Discard'));
t.ok('Cancel and Discard after a "Keep editing" close it', await until(`!${SHEET}`, 4000));
await wait(SETTLE);
t.equal('...over the same player', { player: await js(PLAYER), ...(await place()) }, { player: true, ...player0 });
await back();
t.ok('the next Back closes the player', await until(`!${PLAYER}`, 4000));
await wait(SETTLE);
t.equal('...and nothing else', await place(), page0);

t.equal('nothing threw', exceptions, []);
await end();

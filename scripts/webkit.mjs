// Playwright's WebKit, for a fault that Chrome does not have. It is no dependency of this repo: a
// machine that has `playwright-core` in the home folder's node_modules and its WebKit runs these tests,
// and `npm run e2e` says of another one that it left them out.
//
// It has no address of the internet: every host but this machine goes to a proxy that is not there
// (vibe-kit, test-net), and the page has the fence of every other test. It plays no sound, and nobody has a mouse in it.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PAGE_FENCE } from './no-public-relays.mjs';

function find() {
  try { return createRequire(join(homedir(), 'node_modules', 'x.js'))('playwright-core').webkit; } catch { return null; }
}
export const webkitHere = () => { const w = find(); return !!w && existsSync(w.executablePath()); };

const MUTE_MEDIA = () => {
  const P = HTMLMediaElement.prototype;
  const m = Object.getOwnPropertyDescriptor(P, 'muted');
  const v = Object.getOwnPropertyDescriptor(P, 'volume');
  const hush = (el) => { m.set.call(el, true); v.set.call(el, 0); };
  Object.defineProperty(P, 'muted', { ...m, set() { m.set.call(this, true); } });
  Object.defineProperty(P, 'volume', { ...v, set() { v.set.call(this, 0); } });
  const play = P.play;
  P.play = function () { hush(this); return play.call(this); };
  for (const e of ['loadstart', 'play', 'playing']) {
    document.addEventListener(e, (ev) => { if (ev.target instanceof HTMLMediaElement) hush(ev.target); }, true);
  }
};

/** A phone-size page. Close the browser at the end. */
export async function launchWebKit() {
  const browser = await find().launch({ proxy: { server: 'http://127.0.0.1:9', bypass: 'localhost,127.0.0.1' } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await context.addInitScript(PAGE_FENCE);
  await context.addInitScript(MUTE_MEDIA);
  return { browser, page: await context.newPage() };
}

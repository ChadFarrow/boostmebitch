// Drives the REAL <TabBar> in a real browser and asserts where the dock ends up
// while the on-screen keyboard is open, and — the half that matters — where it
// ends up after the keyboard closes.
//
// WHY THIS IS AN E2E AND NOT A `check:*`. The arithmetic in
// `lib/keyboard-inset.ts` is two additions, and every way it goes wrong is a
// wiring fault between three things a pure function cannot see: a
// `visualViewport` event, what `document.activeElement` says at the moment that
// event fires, and the `translateY` the shipping component actually resolves. The first version of
// the module measured inline from the event handler and passed review; driven
// here it held the dock 300px off the bottom of the screen FOREVER after a
// blur, because during `focusout` the field being left is still
// `document.activeElement`. That is scenario 5, and it is the reason the
// measurement is deferred a frame.
//
// THE VISUAL VIEWPORT IS FAKED, and it has to be: no browser exposes a way to
// raise a keyboard, and headless Chromium has none to raise. What is faked is
// only the SOURCE — a `visualViewport` whose height this script sets, installed
// before the app's own JS runs. Everything downstream of it is the shipping
// code: the real module, mounted by the real <TabBar>, painting a real
// transform that is read back off `getBoundingClientRect()`.
//
// The page is /privacy, which is static, needs no Podcast Index key and no
// signer, and still mounts <TabBar> — it is on every route. The textarea is
// appended by the script rather than reached in the feed for the same reason:
// what is under test is the dock, not the composer.
//
//   npm run build && npm start          # in another terminal
//   npm run e2e:keyboard                # add --headed to watch it
//
// The browser comes from scripts/cdp.mjs: CHROME_PATH, else the usual install
// paths; muted, on a free debug port, and closed on any exit.

import { checker, exit, launchChrome, requireApp, wait } from './cdp.mjs';

const APP = process.env.APP_URL ?? 'http://127.0.0.1:3000';
const HEADED = process.argv.includes('--headed');

// The layout viewport, which the keyboard does NOT change — that is the whole
// premise of the module under test. KB is what the keyboard covers of it.
const LAYOUT_H = 800;
const WIDTH = 390;
const KB = 300;
// What iOS's own bottom toolbar covers when it re-expands, and the shortest
// keyboard that has to keep working. Everything between them is the judgement
// the module makes; see MIN_KEYBOARD_PX in lib/keyboard-inset.ts.
const CHROME_H = 51;
const SHORT_KB = 162;
// What the phone in the report was left holding in `visualViewport.offsetTop`
// after a reply, rounded off the screenshot: 68.3 CSS px on an 874px screen.
const STRANDED = 68;

await requireApp(`${APP}/privacy`,
  `Nothing is serving ${APP}. Start it with \`npm start\` (after \`npm run build\`) in another terminal.`);

const { page } = await launchChrome({ name: 'keyboard', args: ['--disable-gpu'], headed: HEADED });
const { send } = page;
const js = page.jsOrThrow;

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: LAYOUT_H, deviceScaleFactor: 3, mobile: true });
// NOT optional, and it is not about looks: a headless page is not the focused
// page, and Chromium dispatches no focus/blur events to one. Without this
// `focusout` never fires, scenario 5 tests nothing, and the defect it exists to
// catch — a blur that leaves the dock parked off the bottom of the screen —
// passes green.
await send('Emulation.setFocusEmulationEnabled', { enabled: true });

// The fake source, installed before any app script. `window.scrollTo` is
// counted rather than stubbed — scenario 6 asserts the settle nudge actually
// ran, and a stub would assert against itself.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  (() => {
    const L = { resize: [], scroll: [] };
    const fake = {
      height: ${LAYOUT_H}, offsetTop: 0, offsetLeft: 0, width: ${WIDTH}, scale: 1,
      addEventListener: (t, f) => L[t] && L[t].push(f),
      removeEventListener: (t, f) => { const a = L[t]; if (!a) return; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); },
    };
    Object.defineProperty(window, 'visualViewport', { value: fake, configurable: true });
    window.__vv = (h, top = 0, scale = 1) => {
      fake.height = h; fake.offsetTop = top; fake.scale = scale;
      L.resize.forEach((f) => f());
    };
    window.__scrolls = 0;
    // A frame counter, so a scroll log can say WHICH FRAME each call landed in.
    // The settle nudge is only a nudge if its two halves are in different ones —
    // both in the same task leaves the offset where it started and the
    // compositor sees no scroll at all.
    window.__frame = 0;
    (function loop() { window.__frame++; requestAnimationFrame(loop); })();
    window.__scrollLog = [];
    const real = window.scrollTo.bind(window);
    window.scrollTo = (...a) => {
      const r = real(...a);
      window.__scrolls++;
      window.__scrollLog.push({ y: Math.round(window.scrollY), f: window.__frame });
      return r;
    };
  })();
`});

await send('Page.navigate', { url: `${APP}/privacy` });
await wait(2500);

// The nudge needs a document that can actually scroll, and it has to be able to
// scroll BOTH ways — scenario 6 asserts a real movement, and at the very top or
// the very bottom one direction is clamped to nothing.
const makeScrollable = () => js(`(() => {
  if (!document.getElementById('tall')) {
    const d = document.createElement('div');
    d.id = 'tall'; d.style.height = '3000px';
    document.body.appendChild(d);
  }
  window.scrollTo(0, 500);
  window.__scrollLog.length = 0;
  window.__scrolls = 0;
})()`);
await makeScrollable();

// Every read waits a frame first: the module coalesces its measurement into one
// rAF on purpose, so an immediate read is reading the state BEFORE the event.
const read = async () => {
  await wait(80);
  return JSON.parse(await js(`(() => {
    const n = document.querySelector('nav[aria-label="Main"]');
    if (!n) return JSON.stringify({ missing: true });
    const r = n.getBoundingClientRect();
    return JSON.stringify({
      kb: getComputedStyle(document.documentElement).getPropertyValue('--kb-inset').trim(),
      navBottom: Math.round(r.bottom),
      scrolls: window.__scrolls,
      scrollY: Math.round(window.scrollY),
      log: window.__scrollLog.slice(-4),
    });
  })()`));
};

const t = checker();
const check = (l, a, b) => t.equal(l, a, b);

console.log(`\n1. at rest — the dock sits on the bottom of the viewport`);
let s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar ends at the viewport bottom', s.navBottom, LAYOUT_H);
const restBottom = s.navBottom;

console.log(`\n2. the visual viewport shrinks with NOTHING focused — a rubber-band bounce,`);
console.log(`   not a keyboard, and the dock must not move`);
await js(`window.__vv(${LAYOUT_H - KB})`);
s = await read();
check('the variable stays 0px', s.kb, '0px');
check('the tab bar has not moved', s.navBottom, restBottom);

console.log(`\n3. the same shrink with a TEXTAREA focused — the dock hides behind the keyboard`);
await js(`(() => { const t = document.createElement('textarea'); t.id = 'c'; document.body.appendChild(t); t.focus(); })()`);
await js(`window.__vv(${LAYOUT_H - KB})`);
s = await read();
check('the variable is the covered height', s.kb, `${KB}px`);
check('the tab bar is pushed down by exactly that', s.navBottom, restBottom + KB);

console.log(`\n4. a focused BUTTON raises no keyboard, whatever the viewport says`);
await js(`(() => { const b = document.createElement('button'); b.id = 'b'; document.body.appendChild(b); b.focus(); })()`);
await js(`window.__vv(${LAYOUT_H - KB})`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar is back on the bottom', s.navBottom, restBottom);

console.log(`\n5. the keyboard closes the ordinary way — blur, then the viewport reports`);
console.log(`   its height back`);
await js(`document.getElementById('c').focus()`);
await js(`window.__vv(${LAYOUT_H - KB})`);
check('(precondition) the dock is parked', (await read()).kb, `${KB}px`);
await js(`document.getElementById('c').blur()`);
await js(`window.__vv(${LAYOUT_H})`);
s = await read();
check('the variable is 0px again', s.kb, '0px');
check('the tab bar is back on the bottom', s.navBottom, restBottom);
let scrollsBefore = s.scrolls;

console.log(`\n5b. ...and it also comes back on the FOCUSOUT ALONE, with no viewport event.`);
console.log(`    This is the stuck-offset case, and the one that failed: during focusout`);
console.log(`    the field being left is still document.activeElement.`);
// The focusout is dispatched by hand because headless Chromium dispatches no
// focus events to a page that is not the focused page — verified, and with
// Emulation.setFocusEmulationEnabled on as well. The listener under test is a
// plain document-level one, so a synthetic event reaches it exactly as the real
// one does; what is being asserted is what the handler READS, which is real.
await js(`document.getElementById('c').focus()`);
await js(`window.__vv(${LAYOUT_H - KB})`);
check('(precondition) the dock is parked again', (await read()).kb, `${KB}px`);
// The ORDER is the defect: the browser fires focusout while the field is still
// document.activeElement and moves focus after, so dispatching it before the
// blur is what reproduces what an inline measurement reads. Reversed, this
// scenario passes against the broken version too.
await js(`(() => {
  const t = document.getElementById('c');
  t.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  t.blur();
})()`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar is back on the bottom', s.navBottom, restBottom);
scrollsBefore = s.scrolls;

console.log(`\n6. ...and the fixed layer is settled after the dismissal animation`);
// The nudge is what un-strands WebKit's own fixed layer, which our transform
// cannot reach. Counting the calls is not enough to know it happened: the first
// version made both calls in ONE TASK, so the offset ended where it started,
// no scroll was ever composited, and the bar stayed stranded with a transform
// that was already correct. What is asserted here is that the page MOVED and
// that the two halves are in DIFFERENT FRAMES.
// Away from the document bottom first, so the ordinary two-call path is what
// runs here — focusing the textarea scrolled to it, and it is the last element
// on the page. The clamped path is 6b.
await js(`window.scrollTo(0, 500)`);
const beforeNudge = await read();
scrollsBefore = beforeNudge.scrolls;
await wait(600);
s = await read();
check('scrollTo ran the nudge (twice: away and back)', s.scrolls - scrollsBefore, 2);
let [away, back] = s.log.slice(-2);
check('the first half actually moved the page', away.y - beforeNudge.scrollY, 1);
check('the second half is in a LATER frame', back.f > away.f, true);
check('and it put the scroll position back', s.scrollY, beforeNudge.scrollY);
check('and the dock did not move doing it', s.navBottom, restBottom);

console.log(`\n6b. ...including at the very BOTTOM of the page, where a downward nudge`);
console.log(`    is clamped away — which is where someone replying to the last note is`);
await js(`document.getElementById('c').focus()`);
await js(`window.__vv(${LAYOUT_H - KB})`);
await read();
await js(`window.scrollTo(0, 1e6)`);
const atBottom = await read();
scrollsBefore = atBottom.scrolls;
await js(`(() => {
  const t = document.getElementById('c');
  t.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  t.blur();
})()`);
await js(`window.__vv(${LAYOUT_H})`);
await wait(600);
s = await read();
check('the clamped half is retried the other way', s.scrolls - scrollsBefore, 3);
[away, back] = s.log.slice(-2);
check('so the page still moved', away.y - atBottom.scrollY, -1);
check('and still in a LATER frame', back.f > away.f, true);
check('and the scroll position is back', s.scrollY, atBottom.scrollY);
check('and the dock is on the bottom', s.navBottom, restBottom);
await js(`window.scrollTo(0, 500)`);

console.log(`\n7. a bounce at the TOP of the document (negative offsetTop) reads as no keyboard`);
await js(`window.__vv(${LAYOUT_H}, -90)`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar has not moved', s.navBottom, restBottom);

console.log(`\n8. the keyboard closes but the field KEEPS FOCUS, and the browser's own`);
console.log(`   bottom chrome takes its height back — not a keyboard, and the dock`);
console.log(`   must not move`);
// iOS's bottom toolbar collapses on a downward scroll and re-expands on an
// upward one, and it shrinks the VISUAL viewport by its own height while the
// layout viewport is unchanged: the same shape as a keyboard, an order of
// magnitude smaller. The focus test cannot answer it, because the field really
// is still focused — iOS leaves it focused when the keyboard is dismissed by a
// scroll — so this reads as a ~50px keyboard that follows the scroll DIRECTION.
// Reported off a phone as "returns to the bottom when I scroll down but moves
// back up when I scroll up".
await js(`document.getElementById('c').focus()`);
await js(`window.__vv(${LAYOUT_H - CHROME_H})`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar has not moved', s.navBottom, restBottom);

console.log(`\n9. ...and the bounce of scenario 7 with the field still focused`);
// Scenario 7 passes on the focus test alone, so it says nothing about the case
// the phone actually hits: the bounce happens while the composer is focused. A
// negative offsetTop means the visual viewport has travelled ABOVE the layout
// viewport, which is displacement and not coverage.
await js(`window.__vv(${LAYOUT_H}, -90)`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar has not moved', s.navBottom, restBottom);

console.log(`\n10. ...and a SHORT keyboard is still a keyboard`);
// The must-still-work half of 8, and the reason the floor is a floor rather
// than a bigger number: an iPhone's landscape keyboard is about a fifth of the
// screen, far below the portrait one this file otherwise fakes. Raising the
// floor past this brings back the bug #342 exists for, on landscape only.
await js(`window.__vv(${LAYOUT_H - SHORT_KB})`);
s = await read();
check('the variable is the covered height', s.kb, `${SHORT_KB}px`);
check('the tab bar is pushed down by exactly that', s.navBottom, restBottom + SHORT_KB);
await js(`(() => { const t = document.getElementById('c'); t.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); t.blur(); })()`);
await js(`window.__vv(${LAYOUT_H})`);

console.log(`\n11. THE STRANDED VIEWPORT — nothing covers the screen, nothing has focus,`);
console.log(`    and iOS has left the visual viewport scrolled ${STRANDED}px past the`);
console.log(`    layout one. This is the report, and it is the case both earlier`);
console.log(`    versions netted off to a NEGATIVE number and published as 0px.`);
// `bottom: 0` is measured from the layout viewport, so the dock is sitting
// exactly this far above the bottom of the screen with the feed showing under
// it. Measured off the phone: an 874px screen, a 90px bar at full height,
// 68.3px of feed below it. Nothing else in this file reaches this state — the
// bounce scenarios are the same shape with the sign the other way.
// Away from the document bottom first. Scenarios 8-10 focus the textarea, which
// `makeScrollable` leaves as the LAST element on the page, so without this the
// nudge takes the clamped upward retry of 6b and makes three calls rather than
// two. The count is only stable once the scroll position is stated — which is
// itself the lesson of 6: a call count says nothing about whether a scroll
// happened.
await js(`window.scrollTo(0, 500)`);
await js(`window.__vv(${LAYOUT_H}, ${STRANDED})`);
s = await read();
check('the variable is the leftover', s.kb, `${STRANDED}px`);
check('the tab bar is pushed back down by exactly that', s.navBottom, restBottom + STRANDED);
scrollsBefore = s.scrolls;
const beforeStrandNudge = s.scrollY;

console.log(`\n11b. ...and the nudge runs for it too, because the transform only HIDES`);
console.log(`     the leftover — a scroll and back is what settles it at the source`);
await wait(600);
s = await read();
check('scrollTo ran the nudge (twice: away and back)', s.scrolls - scrollsBefore, 2);
[away, back] = s.log.slice(-2);
check('the first half actually moved the page', away.y - beforeStrandNudge, 1);
check('the second half is in a LATER frame', back.f > away.f, true);
check('and it put the scroll position back', s.scrollY, beforeStrandNudge);
await js(`window.__vv(${LAYOUT_H})`);
check('and it relaxes when the viewport comes back', (await read()).navBottom, restBottom);

console.log(`\n12. a keyboard on top of a scrolled viewport — the two terms ADD.`);
console.log(`    Netting them off is what under-corrected the keyboard case by the`);
console.log(`    same number it stranded the dock by afterwards.`);
await js(`document.getElementById('c').focus()`);
await js(`window.__vv(${LAYOUT_H - KB}, ${STRANDED})`);
s = await read();
check('the variable is the keyboard PLUS the lift', s.kb, `${KB + STRANDED}px`);
check('the tab bar is pushed down by exactly that', s.navBottom, restBottom + KB + STRANDED);

console.log(`\n13. a pinch-zoomed page is left alone — above scale 1 offsetTop is a pan`);
console.log(`    offset against a screen no longer painting layout pixels 1:1`);
await js(`window.__vv(${LAYOUT_H - KB}, ${STRANDED}, 2)`);
s = await read();
check('the variable is 0px', s.kb, '0px');
check('the tab bar has not moved', s.navBottom, restBottom);
await js(`(() => { const t = document.getElementById('c'); t.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); t.blur(); })()`);
await js(`window.__vv(${LAYOUT_H})`);

console.log(`\n14. A ROUTE WHOSE CONTENT FITS MUST NOT SCROLL. Reported from an iPhone`);
console.log(`    about /queue: "This page scrolls when it doesn't need to." Every route`);
console.log(`    carried its own bottom clearance (a pb-32, or a min-h-screen) on top of`);
console.log(`    the layout footer's calc(var(--dock-b) + 7rem), which sits under all of`);
console.log(`    them — so a page with three rows was 22px taller than the screen and an`);
console.log(`    empty one 98px. The footer is the ONE clearance; this is what says so.`);
{
  // 390x844 — this repo's reference phone, and the one the report came from.
  // The scenarios above run at 800 tall, which is NOT a free choice here: an
  // empty /queue is 815px of real content (its empty-state card alone is
  // 284px), so at 800 it scrolls for an honest reason and this section would
  // be asserting the size of that card rather than the duplicate clearance.
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: 844, deviceScaleFactor: 3, mobile: true });
  // Real insets: the footer's padding reads env(safe-area-inset-bottom), so at
  // 0 this measures a phone nobody has.
  await send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, left: 0, bottom: 34, right: 0 } });
  for (const path of ['/downloads', '/favorites', '/listen', '/no-such-route-here']) {
    await send('Page.navigate', { url: `${APP}${path}` });
    await wait(4000);
    // The faked visual viewport is re-installed by every navigation at the
    // scenarios' height; tell it the real one, or the dock reads a keyboard
    // that is not there.
    await js(`window.__vv(844)`);
    await wait(300);
    const m = await js(`(() => {
      const de = document.documentElement;
      // The DOCK, by its name: a route can carry a nav of its own (the
      // Library pages' <LibraryNav> on ui-batch), and the first <nav> is then
      // that one, at the top of the page.
      const nav = document.querySelector('nav[aria-label="Main"]');
      const link = document.querySelector('footer a');
      const main = document.querySelector('main');
      const footer = link ? link.closest('footer') : null;
      // The lowest box the route PAINTS: text, a control or a picture, or a
      // box with its own border or background. A plain layout wrapper does not
      // count, because a route-level clearance (a pb-32, a min-h-screen) is
      // exactly a wrapper taller than what it paints.
      const painted = (el, cs) =>
        /^(IMG|SVG|INPUT|BUTTON|TEXTAREA|SELECT|VIDEO|CANVAS)$/i.test(el.tagName)
        || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
        || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none'
        || (parseFloat(cs.borderBottomWidth) > 0 && cs.borderBottomStyle !== 'none');
      let contentBottom = 0;
      for (const el of main ? main.querySelectorAll('*') : []) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.height > 0 && cs.position !== 'fixed' && cs.visibility !== 'hidden' && painted(el, cs)) {
          contentBottom = Math.max(contentBottom, r.bottom + scrollY);
        }
      }
      const natural = contentBottom + (footer ? footer.getBoundingClientRect().height : 0);
      return {
        // What the page scrolls BEYOND its own content plus the one footer
        // clearance. An empty route whose content is honestly taller than the
        // screen may scroll (the empty /favorites carries the OPML import card
        // since #508, and the empty /listen its queue card: 151px and 55px over
        // 844 here); it may not scroll one pixel further than that.
        over: Math.round(de.scrollHeight - Math.max(innerHeight, natural)),
        tall: Math.round(natural - innerHeight),
        // 404 included on purpose: it is short on every branch, and it carried
        // a min-h-screen of its own.
        missing: !!document.body.innerText.match(/Page not found|not found/i),
        // Read at the END of the page: on a route that scrolls, the footer
        // starts below the fold, and what matters is where it lands when the
        // listener has scrolled down to it.
        ...(scrollTo({ top: de.scrollHeight, behavior: 'instant' }), {}),
        linkBottom: link ? Math.round(link.getBoundingClientRect().bottom) : null,
        navTop: nav ? Math.round(nav.getBoundingClientRect().top) : null,
      };
    })()`);
    if (m.tall > 0) console.log(`  note ${path}: its content and the footer are ${m.tall}px taller than the screen — it scrolls for an honest reason`);
    check(`${path} scrolls no further than its content and the footer`, m.over <= 1, true);
    // The other half: the clearance that was removed must not have been doing
    // a job. The footer's own link is the lowest content on these routes.
    check(`${path} keeps its last content clear of the dock`,
      m.linkBottom !== null && m.navTop !== null && m.linkBottom <= m.navTop, true);
  }
}

console.log(t.fails ? `\n${t.fails} FAILED` : '\nall keyboard-inset checks passed');
await exit(t.fails ? 1 : 0);

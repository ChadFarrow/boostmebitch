// "What I post to Nostr" on Settings › Nostr: one choice for boosts, streamed sats and playlists,
// and a table under "Fine tune" with the same three for each (Chad, 2026-12-30).
//
//   npm run e2e -- only nostrposts
//   ONLY=table,held ... runs only these sections.   SHOTS=<dir> ... also saves pictures.
//   TWO=1: a build with boosts and playlists alone (no streamed sats), which shows the choice too.
//
// WHAT IT PINS (the rules are in lib/nostr-posts.ts, `check:nostrposts`):
//   first   nobody chose yet: no button is pressed, the text says what goes out and names what a press
//           sets, and to look at the page writes nothing.
//   top     a press writes the keys that the code that posts reads, for each kind, and Anonymous sets
//           the playlists to None and says so. No key of its own.
//   table   "Fine tune" says open or closed; each row is a radio group with a name, arrow keys work,
//           Tab stops once in a row, a playlist has no control for Anonymous, the diamond is there, and
//           a row that differs lets go of the button on top. The next press on top sets them all.
//   keeps   what a person chose before stays, and another tab's change shows at once.
//   held    the name on streamed payments makes less go out, Amber cannot do it: the page says so.
//   lost    a browser that keeps nothing: the page says that the choice is for this visit.
//   layout  320, 375 x 667, 390, 844 x 390 and 1280, 200% text, both themes: no sideways overflow, every
//           cell 60 by 44, borders and text with enough contrast.
import { mkdirSync, writeFileSync } from 'node:fs';
import { checker, exit, wait } from './cdp.mjs';
import { POSTS, POSTS_SAY, goSettings, openFineTune, postAll, postCell } from './settings-nav.mjs';
import { openSignedInPage } from './signed-in-page.mjs';

const P = await openSignedInPage('nostrposts');
const { js, until, send, press, key, ls, npub } = P;
const t = checker();
const TWO = process.env.TWO === '1';
const { SHOTS } = process.env;
const ONLY = (process.env.ONLY ?? '').split(',').filter(Boolean);

const KEYS = { boosts: 'bmb:share_nostr', who: 'bmb:share_nostr_as', streamed: `bmb:stream_record_as:${npub}`, playlists: `bmb:nostr_send:playlists:${npub}` };
const stored = async () => { const out = []; for (const k of ['boosts', 'who', ...(TWO ? [] : ['streamed']), 'playlists']) out.push(await ls(KEYS[k])); return out; };
/** [boosts, streamed, playlists], without the streamed sats on a build that has none. */
const kinds = (b, s, p) => (TWO ? [b, p] : [b, s, p]);
const says = () => js(`document.querySelector('[data-posts-say]')?.textContent.replace(/\\s+/g, ' ').trim() ?? null`);
const all = () => js(`${POSTS}?.textContent.replace(/\\s+/g, ' ') ?? null`);
const now = async () => { const s = await js(POSTS_SAY); return [s?.top, ...kinds(s?.boosts, s?.streamed, s?.playlists)]; };
const right = () => js(`document.querySelector('[data-fine-tune]')?.textContent.replace(/[›▾]/g, '').replace('Fine tune', '').trim()`);
const open = async (extra = {}, table = true) => {
  await P.start({ extra });
  const there = await goSettings(js, 'nostr') && await until(`!!${POSTS}`, 5000);
  return there && (!table || await openFineTune(js));
};
const NONE_YET = TWO ? 'playlists' : 'streamed sats and playlists';
const NOT_PICKED = `Not picked yet. Boosts go to your feed, nothing else is posted. A choice here also sets ${NONE_YET}.`;

const sections = {
  async first() {
    await P.size(375, 667);
    t.ok('the choice is on Settings › Nostr', await open({}, false));
    t.equal('three buttons, and none is pressed', await js(`[...${POSTS}.querySelectorAll('[role="group"] button')].map((b) => b.textContent.trim() + ':' + b.getAttribute('aria-pressed'))`), ['My feed:false', 'Anonymous:false', 'None:false']);
    t.equal('...the group has the name of the question', await js(`(() => { const g = ${POSTS}.querySelector('[role="group"]'); return document.getElementById(g.getAttribute('aria-labelledby'))?.textContent; })()`), 'What I post to Nostr');
    t.equal('the text says what goes out now, and names what a press sets', await says(), NOT_PICKED);
    t.equal('...a screen reader hears it change', await js(`document.querySelector('[data-posts-say]').getAttribute('role')`), 'status');
    t.ok('...and that a post is for good', /Posts are public for good\./.test(await all()), await all());
    t.equal('...what a record of streamed sats tells stands there only where they can be posted', /Streamed sats say what you heard, when and what you paid/.test(await all()), !TWO);
    t.equal('"Fine tune" is closed, and says that nothing is picked', [await js(`document.querySelector('[data-fine-tune]').getAttribute('aria-expanded')`), await right(), await js(`!!document.querySelector('[data-posts-table]')`)], ['false', 'not picked yet', false]);
    t.ok('it opens', await openFineTune(js));
    t.equal('...boosts on My feed, the rest on None', await now(), ['', ...kinds('My feed', 'None', 'None')]);
    t.equal('to look at the page writes nothing', await stored(), TWO ? [null, null, null] : [null, null, null, null]);
    t.ok('the old rows are gone', await js(`!document.querySelector('[data-nostr-send]') && !/When I boost|When I stream sats/.test(document.querySelector('main').textContent)`));
    t.ok('"More about what is sent" tells what a SAVE sends', /With My feed for playlists, PUBLISH and SAVE also (send a public copy|tell Nostr apps)/.test(await js(`document.querySelector('[data-nostr-more]').textContent`)));
    await js('history.back()'); await until(`location.pathname === '/settings'`, 8000);
    t.equal('the list says it too', await P.value('group-nostr'), 'Posts: not picked yet');
  },

  async top() {
    await P.size(375, 667); await open({}, false);
    await press(postAll('My feed'));
    t.ok('My feed: boosts, streamed sats and playlists', await until(`localStorage.getItem('${KEYS.playlists}') === '1'`, 3000));
    t.equal('...in the keys that the code that posts reads', await stored(), ['1', 'self', ...(TWO ? [] : ['self']), '1']);
    t.equal('...the text', await says(), `Posted by you, with your name. Boosts show in your feed, and in the chat of a live stream. ${TWO ? 'Playlists' : 'Streamed sats and playlists'} are public too, but stay quiet.`);
    t.equal('...and "Fine tune"', await right(), 'all the same');
    t.equal('...the person of an extension hears what to allow, with the table closed', /signer asks for kind 3369, choose “always allow”/.test(await all()), !TWO);
    await openFineTune(js);
    t.equal('...every row of the table', await now(), ['My feed', ...kinds('My feed', 'My feed', 'My feed')]);
    await press(postAll('Anonymous'));
    t.equal('Anonymous: the playlists go to None', await now(), ['Anonymous', ...kinds('Anonymous', 'Anonymous', 'None')]);
    t.equal('...in the keys too', await stored(), ['1', 'site', ...(TWO ? [] : ['site']), '0']);
    t.ok('...and the text says so', (await says()).endsWith('Playlists aren’t posted.') && /^Posted by /.test(await says()), await says());
    t.ok('...with what an Anonymous boost note costs', /1% of the boost \+ network fee/.test(await all()), await all());
    await press(postAll('None'));
    t.equal('None', [await now(), await ls(KEYS.boosts), await ls(KEYS.playlists)], [['None', ...kinds('None', 'None', 'None')], '0', '0']);
    t.ok('...and the text says that the sats still go', /^Nothing is posted\..*The sats still go out\.$/.test(await says()), await says());
    t.equal('no key of its own: nothing about "posts" is stored', await js(`Object.keys(localStorage).filter((k) => /post/i.test(k))`), []);
  },

  async table() {
    await P.size(375, 667); await open({}, true);
    t.equal('"Fine tune" says that it is open, and which part it opens', await js(`(() => { const b = document.querySelector('[data-fine-tune]'); return [b.getAttribute('aria-expanded'), document.getElementById(b.getAttribute('aria-controls')) === document.querySelector('[data-posts-table]')]; })()`), ['true', true]);
    t.equal('each row is a radio group with a name', await js(`[...document.querySelectorAll('[data-posts-table] [role="radiogroup"]')].map((g) => document.getElementById(g.getAttribute('aria-labelledby')).textContent)`), kinds('Boosts', 'Streamed sats', 'Playlists I save'));
    t.equal('each choice has its row in its name; a playlist cannot be anonymous', await js(`[...document.querySelectorAll('[data-posts-table] input')].map((i) => i.type + ' ' + i.getAttribute('aria-label'))`),
      kinds('Boosts', 'Streamed sats', 'Playlists I save').flatMap((r) => ['My feed', ...(r.startsWith('Playlists') ? [] : ['Anonymous']), 'None'].map((c) => `radio ${r}: ${c}`)));
    t.equal('...where the table has a dash, and words for a screen reader', await js(`(() => { const s = document.querySelector('[data-choice="playlists"] .sr-only:not(input)'); return [s.textContent, s.previousElementSibling.textContent]; })()`), ['Anonymous: not possible', '–']);
    t.equal('the choice has a diamond, not a colour alone', await js(`[...document.querySelectorAll('[data-posts-table] label')].filter((l) => l.textContent.includes('◆') !== l.querySelector('input').checked).length`), 0);

    await press(postAll('My feed')); await press(postCell('boosts', 'Anonymous'));
    t.equal('one row that differs: no button on top is pressed', await now(), ['', ...kinds('Anonymous', 'My feed', 'My feed')]);
    t.equal('...and the text and the right side say it', [await says(), await right()], [`Your own mix. Pick one above to set boosts${TWO ? '' : ', streamed sats'} and playlists again.`, 'your own mix']);
    await press(postCell('boosts', 'My feed'));
    t.equal('...the same for all again: My feed is pressed by itself', await now(), ['My feed', ...kinds('My feed', 'My feed', 'My feed')]);

    // The keyboard: one Tab stop in a row, the arrows go between the choices.
    await js(`document.querySelector('[data-fine-tune]').focus()`);
    const stops = [];
    for (let i = 0; i < kinds(1, 2, 3).length; i++) { await key('Tab', 'Tab', 9); stops.push(await js(`document.activeElement.getAttribute('aria-label')`)); }
    t.equal('Tab stops once in a row, on what is chosen', stops, kinds('Boosts: My feed', 'Streamed sats: My feed', 'Playlists I save: My feed'));
    t.ok('...and the box shows the focus', await js(`getComputedStyle(document.activeElement.nextElementSibling).outlineStyle !== 'none'`));
    await key('ArrowRight', 'ArrowRight', 39);
    t.equal('the right arrow, on the playlists: None', [await js(`document.activeElement.getAttribute('aria-label')`), (await now()).at(-1), await ls(KEYS.playlists)], ['Playlists I save: None', 'None', '0']);
    await key('ArrowLeft', 'ArrowLeft', 37);
    t.equal('...and the left one: back', [(await now()).at(-1), await ls(KEYS.playlists)], ['My feed', '1']);
    await js(`document.querySelector('[data-fine-tune]').focus()`); await key('Enter', 'Enter', 13);
    t.ok('Enter on "Fine tune" closes it', await until(`!document.querySelector('[data-posts-table]') && document.querySelector('[data-fine-tune]').getAttribute('aria-expanded') === 'false'`, 3000));
    await openFineTune(js); await press(postCell('boosts', 'None')); await press(postCell('playlists', 'None'));
    if (!TWO) await press(postCell('streamed', 'Anonymous'));
    await press(postAll('None'));
    t.equal('a press on top after a mix sets them all', await now(), ['None', ...kinds('None', 'None', 'None')]);

    await press(postAll('My feed'));
    await press(`document.querySelector('[data-nostr-reset]')`); await wait(300);
    t.equal('RESET TO DEFAULTS: as on the first day, and the table stays open', [await now(), await says(), await ls(KEYS.playlists), await ls(KEYS.streamed)], [['', ...kinds('My feed', 'None', 'None')], NOT_PICKED, null, null]);
  },

  async keeps() {
    await P.size(390, 844);
    // With streamed sats a mix that nobody chose; without them the two that are left agree.
    const cases = [
      ['boosts on Don\'t post, and nothing else ever chosen: None is what goes out', { [KEYS.boosts]: '0' }, ['None', ...kinds('None', 'None', 'None')]],
      ['boosts Anonymous, and nothing else ever chosen', { [KEYS.who]: 'site' }, [TWO ? 'Anonymous' : '', ...kinds('Anonymous', 'None', 'None')]],
      ['the box beside SAVE was ticked', { [KEYS.playlists]: '1' }, [TWO ? 'My feed' : '', ...kinds('My feed', 'None', 'My feed')]],
      ...(TWO ? [] : [['streamed sats were on Anonymous', { [KEYS.streamed]: 'site' }, ['', 'My feed', 'Anonymous', 'None']],
        ['the three were Anonymous, Anonymous and off', { [KEYS.who]: 'site', [KEYS.streamed]: 'site' }, ['Anonymous', 'Anonymous', 'Anonymous', 'None']]]),
    ];
    for (const [name, extra, want] of cases) {
      await open(extra);
      const after = await js(`JSON.stringify(${JSON.stringify(Object.keys(extra))}.map((k) => localStorage.getItem(k)))`);
      t.equal(`before: ${name}`, [await now(), JSON.parse(after)], [want, Object.values(extra)]);
    }
    await open({ [KEYS.who]: 'site' }, false);
    if (!TWO) t.equal('...the text for boosts Anonymous, nothing else chosen', await says(), `Not picked yet. Boosts go out as Anonymous, nothing else is posted. A choice here also sets ${NONE_YET}.`);
    await open({});
    // Another tab: an empty frame of this origin writes, and only the other documents hear `storage`.
    await js(`(() => { const f = document.body.appendChild(document.createElement('iframe')); f.contentWindow.localStorage.setItem('${KEYS.playlists}', '1'); f.contentWindow.localStorage.setItem('bmb:share_nostr', '0'); return 1; })()`);
    await wait(400);
    t.equal('a change in another tab shows at once', await now(), ['', ...kinds('None', 'None', 'My feed')]);
  },

  async held() {
    if (TWO) return;
    await P.size(375, 667);
    const mine = { [KEYS.streamed]: 'self', [KEYS.playlists]: '1' };
    await open({ ...mine, 'bmb:stream_name': 'none' }, false);
    t.ok('no name on streamed payments: the text does not say that they are posted', /Streamed sats aren’t posted\./.test(await says()), await says());
    t.ok('...and why, with the table closed', /Streamed sats are not posted: the name on streamed payments is “None” \(Wallet and payments\)/.test(await all()), await all());
    await openFineTune(js);
    t.ok('...and at its row with the table open, once', await js(`/is “None”/.test(document.querySelector('[data-choice="streamed"]').textContent) && ${POSTS}.textContent.split('is “None”').length === 2`));
    t.equal('...the choice itself stays', await now(), ['My feed', 'My feed', 'My feed', 'My feed']);
    await open({ ...mine, 'bmb:stream_name': 'anonymous' }, false);
    t.ok('Anonymous there: they go out as Anonymous', /Streamed sats go out as Anonymous\./.test(await says()) && /because the name on streamed payments is “Anonymous”/.test(await all()), await all());
    await open({ [KEYS.who]: 'site', [KEYS.streamed]: 'site', 'bmb:stream_name': 'none' }, false);
    t.ok('Anonymous on top, no name there: not posted', /Streamed sats and playlists aren’t posted\./.test(await says()) && /is “None”/.test(await all()), await all());

    // Amber opens for each signature: there is no such choice, and the button on top says so.
    await open({ 'bmb:signer': 'amber' });
    t.equal('Amber: no "Mine" for streamed sats', await js(`[...document.querySelectorAll('[data-choice="streamed"] input')].map((i) => i.getAttribute('aria-label'))`), ['Streamed sats: Anonymous', 'Streamed sats: None']);
    await press(postAll('My feed'));
    t.equal('...My feed on top sets them to None, and is pressed', [await now(), await ls(KEYS.streamed)], [['My feed', 'My feed', 'None', 'My feed'], 'none']);
    t.ok('...and says so', /Streamed sats aren’t posted\./.test(await says()) && /can’t go out in your name with Amber: it would open for each payment/.test(await all()), await all());
    await open({ ...mine, 'bmb:signer': 'amber' }, false);
    t.ok('...a My feed from another signer: still not posted, and why', /Streamed sats are not posted with Amber: it would open for each payment/.test(await all()), await all());
    t.equal('...and it stays stored, for that signer', await ls(KEYS.streamed), 'self');
    // The engine still sends those, signed by the site: "not posted" would be a lie about a record that stays for good.
    await open({ ...mine, [KEYS.boosts]: '0', [KEYS.playlists]: '0', 'bmb:signer': 'amber', 'bmb:stream_name': 'anonymous' }, false);
    t.ok('...with an Anonymous name on the payments they go out as Anonymous, and the page says so', !/not posted|Nothing is posted/.test(await all()) && /Streamed sats go out as Anonymous, because the name/.test(await all()), await all());
    t.equal('...in the table too', await openFineTune(js) && await now(), ['', 'None', 'Anonymous', 'None']);

    // The record is anonymous, the payment is not: two settings, and one can be taken for the other.
    const NAMED = /Each streamed payment still shows your name and Nostr key to the people you pay \(Wallet and payments\)\./;
    await open({}, false); await press(postAll('Anonymous'));
    t.ok('Anonymous on top, the name still on the payments: the page says so, with no wallet and no streaming', NAMED.test(await all()) && await ls('bmb:stream_name') !== 'anonymous', await all());
    await openFineTune(js);
    t.ok('...at the row with the table open, once', await js(`${NAMED}.test(document.querySelector('[data-choice="streamed"]').textContent) && document.querySelectorAll('[data-posts-named]').length === 1`));
    await press(postCell('boosts', 'My feed'));
    t.ok('...also when that row alone is Anonymous', NAMED.test(await all()));
    await press(postCell('streamed', 'My feed'));
    t.ok('...and not on My feed', !NAMED.test(await all()));
    await open({ [KEYS.who]: 'site', [KEYS.streamed]: 'site', 'bmb:stream_name': 'anonymous' }, false);
    t.ok('...nor with an Anonymous payment', !NAMED.test(await all()));

    await P.start({ signedIn: false }); await goSettings(js, 'nostr'); await until(`!!document.querySelector('[data-choice="streamed"]')`, 5000);
    t.equal('signed out: the one kind there is, as a row with Anonymous and None', [await js(`!!${POSTS}`), await js(`[...document.querySelectorAll('[data-choice="streamed"] button')].map((b) => b.textContent.trim() + ':' + b.getAttribute('aria-pressed'))`)], [false, ['Anonymous:false', 'None:true']]);
  },

  async lost() {
    await P.size(390, 844); await open({});
    await js(`(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (/share_nostr|stream_record_as|nostr_send/.test(k)) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; return 1; })()`);
    await press(postAll('Anonymous'));
    t.equal('a full store: the choice holds', await now(), ['Anonymous', ...kinds('Anonymous', 'Anonymous', 'None')]);
    t.ok('...and the text says for how long', /This visit only: this browser did not keep it\./.test(await says()), await says());
    // Room for a "1" over a "0", none for the name: on disk that would be My feed, more than either choice.
    await open({ [KEYS.boosts]: '0' });
    await js(`(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === '${KEYS.who}') throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); }; return 1; })()`);
    await press(postAll('Anonymous'));
    t.equal('None to Anonymous, and only the name finds no room: after a reload it is None again, never My feed', [(await now())[1], await ls(KEYS.boosts), await ls(KEYS.who)], ['Anonymous', '0', null]);
  },

  async layout() {
    const look = () => js(`(() => { const de = document.documentElement; const rgb = (c) => { const n = c.match(/[\\d.]+/g).map(Number); return [n[0], n[1], n[2], n[3] ?? 1]; };
      const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
      const lum = (c) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const ground = (el) => { const all = []; for (let x = el; x; x = x.parentElement) all.unshift(rgb(getComputedStyle(x).backgroundColor)); return all.reduce((u, c) => over(c, u), [128, 128, 128]); };
      const out = []; const c = ${POSTS};
      if (de.scrollWidth > de.clientWidth) out.push('sideways ' + (de.scrollWidth - de.clientWidth));
      for (const l of c.querySelectorAll('[data-posts-table] label')) { const r = l.getBoundingClientRect(); if (r.width < 59.5 || r.height < 43.5) out.push('cell ' + Math.round(r.width) + 'x' + Math.round(r.height));
        const box = l.querySelector('input').nextElementSibling; const g = ground(box); const b = ratio(over(rgb(getComputedStyle(box).borderTopColor), g), g); if (b < 3) out.push('border ' + b.toFixed(2)); }
      for (const b of c.querySelectorAll('button')) { const r = b.getBoundingClientRect(); if (r.height < 43.5 || b.scrollWidth > b.clientWidth + 1) out.push('button ' + b.textContent.trim() + ' ' + Math.round(r.height) + ' ' + b.scrollWidth + '>' + b.clientWidth); }
      const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) { const el = walk.currentNode.parentElement; if (!walk.currentNode.data.trim() || el.closest('.sr-only') || !el.getClientRects().length) continue;
        const g = ground(el); const x = ratio(over(rgb(getComputedStyle(el).color), g), g); if (x < 4.5) out.push(x.toFixed(2) + ' ' + walk.currentNode.data.trim().slice(0, 18));
        const range = document.createRange(); range.selectNodeContents(walk.currentNode); for (const r of range.getClientRects()) if (r.right > innerWidth + 0.5 || r.left < -0.5) out.push('off ' + walk.currentNode.data.trim().slice(0, 18)); }
      return [...new Set(out)]; })()`);
    for (const theme of ['dark', 'light']) for (const [w, h, isPhone, big] of [[320, 568, true], [375, 667, true], [390, 844, true, true], [844, 390, true], [1280, 800, false]]) {
      await P.size(w, h, isPhone);
      await open({ ...(theme === 'light' ? { 'bmb:theme': 'light' } : {}), 'bmb:stream_name': 'anonymous' });
      if (big) await js(`(() => { document.documentElement.style.fontSize = '200%'; return 1; })()`);
      const bad = {};
      for (const label of ['My feed', 'Anonymous', 'None']) { await press(postAll(label)); await wait(150); const p = await look(); if (p.length) bad[label] = p; }
      await press(postCell('boosts', 'My feed')); await wait(150); const p = await look(); if (p.length) bad.mix = p;
      t.equal(`${w} x ${h}${big ? ', text at 200%' : ''}, ${theme}: it fits, a cell is 60 by 44, and all of it can be read`, bad, {});
    }
  },
};
/** SHOTS=<dir>: the page in each state, for eyes and for the review. A phone is 390 x 844, a desktop 1280 x 800. */
async function pictures() {
  mkdirSync(SHOTS, { recursive: true });
  const mine = { [KEYS.streamed]: 'self', [KEYS.playlists]: '1' };
  const states = [
    ['not-picked', {}, false], ['not-picked-open', {}, true], ['my-feed', mine, false], ['my-feed-open', mine, true],
    ['anonymous-open', { [KEYS.who]: 'site', [KEYS.streamed]: 'site' }, true], ['none', { [KEYS.boosts]: '0' }, false],
    ['mix-open', { ...mine, [KEYS.who]: 'site' }, true], ['held-open', { ...mine, 'bmb:stream_name': 'none' }, true], ['amber-open', { ...mine, 'bmb:signer': 'amber' }, true],
  ];
  for (const [size, w, h, deviceScaleFactor] of [['phone', 390, 844, 3], ['small', 375, 667, 2], ['desktop', 1280, 800, 1]]) for (const theme of ['dark', 'light']) {
    const look = theme === 'light' ? { 'bmb:theme': 'light' } : {};
    const save = async (name) => writeFileSync(`${SHOTS}/${TWO ? 'two-' : ''}${name}-${size}${theme === 'light' ? '-light' : ''}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor, mobile: size !== 'desktop' });
    for (const [name, extra, table] of states) {
      if (size === 'small' && !/^(not-picked|my-feed-open|mix-open)$/.test(name)) continue;
      await open({ ...look, ...extra }, table);
      await js(`(() => { scrollBy(0, ${POSTS}.closest('section').getBoundingClientRect().top - 135); return 1; })()`); await wait(300);
      await save(name);
    }
    if (size === 'small') continue;
    await P.start({ extra: { ...look, ...mine } }); await P.go('/settings'); await until(`!!${P.row('group-nostr')}`, 8000); await wait(300); await save('list');
    if (TWO) continue;
    await P.start({ signedIn: false, extra: look }); await goSettings(js, 'nostr'); await wait(500); await save('signed-out');
    await P.go('/privacy'); await js(`(() => { [...document.querySelectorAll('p')].find((p) => p.textContent.includes('What I post to Nostr'))?.scrollIntoView({ block: 'center' }); return 1; })()`); await wait(300); await save('privacy');
  }
}

for (const name of ONLY) if (!Object.hasOwn(sections, name)) t.fail(`no section "${name}"`);
for (const [name, run] of Object.entries(sections)) { if (ONLY.length && !ONLY.includes(name)) continue; console.log(`\n${name}`); await run(); }
if (SHOTS) await pictures();

t.equal('no uncaught page errors', P.errors, []);
console.log(`\n${t.count - t.fails} of ${t.count} passed`);
P.relay.close?.();
await exit(t.fails ? 1 : 0);

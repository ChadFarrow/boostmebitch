// End-to-end for SCAN on the "Bunker URI" screen: the camera reads a bunker://
// QR code and signs in, against nothing but this machine.
//
// Usage:
//   npm run build && npm run e2e:server -- start -p 4040      # in another terminal
//   APP_URL=http://127.0.0.1:4040 npm run e2e:bunkerscan
//   SHOT_DIR=<folder> … writes a picture of the open scanner at each phone size
//
// WHY (Chad, 2026-12-24). His Bunker46 shows the link as text and as a QR code
// on a computer. To sign in on the phone, he had to move the text there.
//
// THE CAMERA IS A FILE. Chrome plays a clip as its camera
// (`--use-file-for-fake-video-capture`), so each clip needs its own browser. The
// clip is drawn here: the code as Bunker46 draws it (256 px, margin 2, level M),
// turned a little and out of focus, on a dark page. A real phone camera, its
// focus and the Home Screen app are NOT covered by this.
//
// What it pins, each part in its own browser, side by side:
//   A. Scan → signed in. The camera is asked for after the tap only, with no
//      audio track. The code stays in view for the seconds the signer takes to
//      answer, and the signer still gets ONE `connect`: a bunker link works
//      once. The camera is off before that connect. A sound that plays goes on.
//      A link the signer refuses gives the same error as a paste, with no retry.
//   B. A wrong code (a nostrconnect link here) gives one line, the camera stays
//      on, and its text is nowhere: DOM, storage, address, console, requests.
//      Back, ×, Stop camera, a hidden page and a leave each stop the track.
//      A picture of the code signs in. The sizes at 390x844 and 375x667.
//   C. A refused camera gives one line, and a paste still signs in.
//   D. No camera gives one line. A computer has no Scan button.
//
// NOTHING REACHES A PUBLIC RELAY: the fence of cdp.mjs, and each key is made
// for the run.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { encodeQR } from 'qr';
import { createRelay } from './local-relay.mjs';
import { checker, exit, launchChrome, requireApp, SEEN_WHATS_NEW, wait } from './cdp.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44 } from 'nostr-tools';

const APP = process.env.APP_URL ?? 'http://localhost:3000';
await requireApp(`${APP}/privacy`, `Nothing is serving ${APP}.`);
const SHOTS = process.env.SHOT_DIR;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'bmb-bunker-scan-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

// ---- the pictures -------------------------------------------------------------

/** Bunker46's picture of a link: 256 px, a margin of 2, black on white. */
function code(text) {
  const bits = encodeQR(text, 'raw', { ecc: 'medium', border: 2 });
  const at = (v) => Math.min(bits.length - 1, Math.floor(v * bits.length));
  return (u, v) => (bits[at(v)][at(u)] ? 0 : 255);
}

/** One camera frame, gray: the code `size` px wide, turned `turn` radians, out of focus. */
function frame(w, h, text, size, turn) {
  const ink = code(text);
  const sharp = new Float32Array(w * h).fill(24);
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [dx, dy] = [x - w / 2, y - h / 2];
      const [u, v] = [(c * dx + s * dy) / size + 0.5, (-s * dx + c * dy) / size + 0.5];
      if (u >= 0 && u < 1 && v >= 0 && v < 1) sharp[y * w + x] = ink(u, v);
    }
  }
  const out = Buffer.alloc(w * h, 40);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let sum = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) sum += sharp[(y + j) * w + x + i];
      out[y * w + x] = 25 + (sum / 9) * 0.8;
    }
  }
  return out;
}

/** The clip Chrome plays as its camera (YUV4MPEG2, no color). */
function clip(name, text) {
  const [w, h] = [1280, 720];
  const color = Buffer.alloc((w * h) / 2, 128);
  const parts = [Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420jpeg\n`)];
  for (const turn of [0.06, 0.075]) parts.push(Buffer.from('FRAME\n'), frame(w, h, text, 380, turn), color);
  const path = join(dir, `${name}.y4m`);
  writeFileSync(path, Buffer.concat(parts));
  return path;
}

/** A gray PNG, for the picture chooser: a phone screenshot with the code in it. */
function png(name, text) {
  const [w, h] = [600, 1000];
  const gray = frame(w, h, text, 400, 0);
  const rows = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) gray.copy(rows, y * (w + 1) + 1, y * w, (y + 1) * w);
  const crcOf = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(data.length); crc.writeUInt32BE(crcOf(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8;
  const path = join(dir, `${name}.png`);
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
  return path;
}

// ---- the stand-in bunker ------------------------------------------------------

/** A signer on its own local relay. As Bunker46: the secret works for one client. */
async function bunker({ answerAfterMs = 0 } = {}) {
  const port = await createRelay({ port: 0, log: null }).ready;
  const relay = `ws://127.0.0.1:${port}`;
  const [userSk, sk] = [generateSecretKey(), generateSecretKey()];
  const pk = getPublicKey(sk);
  const secret = `e2esecret${Math.random().toString(36).slice(2, 14)}`;
  const me = { relay, userPk: getPublicKey(userSk), secret, link: `bunker://${pk}?relay=${encodeURIComponent(relay)}&secret=${secret}`, connects: [], refuse: false };
  const ws = new WebSocket(relay);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.send(JSON.stringify(['REQ', 'bunker', { kinds: [24133], '#p': [pk] }]));
  ws.addEventListener('message', async (m) => {
    const msg = JSON.parse(m.data);
    if (msg[0] !== 'EVENT' || msg[1] !== 'bunker') return;
    const ev = msg[2];
    const key = nip44.v2.utils.getConversationKey(sk, ev.pubkey);
    let req;
    try { req = JSON.parse(nip44.v2.decrypt(ev.content, key)); } catch { return; }
    const answer = {
      connect: () => {
        me.connects.push({ client: ev.pubkey, secret: req.params[1], at: Date.now() });
        const owner = me.connects.find((c) => c.secret === secret)?.client;
        return !me.refuse && req.params[1] === secret && owner === ev.pubkey ? { result: 'ack' } : { error: 'Invalid or used secret' };
      },
      get_public_key: () => ({ result: me.userPk }),
      ping: () => ({ result: 'pong' }),
      sign_event: () => ({ result: JSON.stringify(finalizeEvent(JSON.parse(req.params[0]), userSk)) }),
    }[req.method]?.() ?? { error: `unsupported: ${req.method}` };
    if (req.method === 'connect') await wait(answerAfterMs);
    ws.send(JSON.stringify(['EVENT', finalizeEvent({
      kind: 24133, created_at: Math.floor(Date.now() / 1000), tags: [['p', ev.pubkey]],
      content: nip44.v2.encrypt(JSON.stringify({ id: req.id, ...answer }), key),
    }, sk)]));
  });
  return me;
}

// ---- a phone ------------------------------------------------------------------

const CARD = `document.querySelector('[role="dialog"]')`;
const SCAN = `[...(${CARD}?.querySelectorAll('button') ?? [])].find((b) => b.offsetParent !== null && /^scan$/i.test(b.innerText.trim()))`;
const button = (re) => `[...(${CARD}?.querySelectorAll('button, a') ?? [])].find((b) => b.offsetParent !== null && ${re}.test((b.innerText || b.getAttribute('aria-label') || '').trim()))`;
const STATUS = `(${CARD}?.querySelector('[data-bunker-scan] [role="status"]')?.checkVisibility() ? ${CARD}.querySelector('[data-bunker-scan] [role="status"]').innerText : '')`;
const CAMERA_ON = `window.__cam.tracks.some((t) => t.readyState === 'live')`;

/** A browser whose tab records each camera request and every place a text could leak to. */
async function phone(name, args, { ua = IPHONE, relay } = {}) {
  const { page } = await launchChrome({ name: `bunker-scan-${name}`, autoplay: true, args: ['--disable-gpu', ...args] });
  const { send, js, until } = page;
  const heard = [];
  page.on((m) => {
    if (m.method === 'Runtime.consoleAPICalled') heard.push(`console ${JSON.stringify(m.params.args.map((a) => a.value ?? a.description ?? a.preview))}`);
    if (m.method === 'Runtime.exceptionThrown') heard.push(`exception ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
    if (m.method === 'Network.requestWillBeSent') heard.push(`request ${m.params.request.url} ${m.params.request.postData ?? ''}`);
  });
  for (const domain of ['Page', 'Runtime', 'Network']) await send(`${domain}.enable`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    ${SEEN_WHATS_NEW}
    window.__cam = { asked: [], tracks: [] };
    const media = navigator.mediaDevices;
    if (!media) return;
    const real = media.getUserMedia.bind(media);
    media.getUserMedia = async (want) => {
      window.__cam.asked.push(JSON.parse(JSON.stringify(want)));
      const stream = await real(want);
      window.__cam.tracks.push(...stream.getTracks());
      return stream;
    };
  })();` });
  const size = async (w, h, mobile = true) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
  };
  const agent = (userAgent, platform) => send('Network.setUserAgentOverride', { userAgent, platform });
  if (ua) await agent(ua, ua === IPHONE ? 'iPhone' : 'Linux armv81');
  await size(390, 844);
  const press = (expr) => page.tap(expr);
  /** A fresh, signed-out page with the bunker screen open. */
  async function bunkerScreen() {
    await send('Page.navigate', { url: `${APP}/privacy` });
    await until('document.readyState === "complete"', 30000);
    await js(`localStorage.clear(); sessionStorage.clear(); ${relay ? `localStorage.setItem('bmb:relays', ${JSON.stringify(JSON.stringify([relay]))});` : ''} 1`);
    await send('Page.navigate', { url: `${APP}/listen` });
    const trigger = `document.querySelector('header button[aria-haspopup="menu"]')`;
    await until(`document.readyState === "complete" && !!${trigger}`, 30000, 100);
    const item = `[...document.querySelectorAll('[role="menu"] button, [role="menu"] a')].find((b) => /Sign in with Nostr/i.test(b.innerText))`;
    for (let i = 0; i < 20 && !(await js(`!!${item}`)); i++) { await press(trigger); await wait(250); } // until React has the page
    await press(item);
    await until(`!!${button('/^Bunker URI/i')}`, 8000, 100);
    await press(button('/^Bunker URI/i'));
    return until(`!!${CARD}?.querySelector('input[aria-label="bunker:// URI"]')`, 5000, 100);
  }
  return { ...page, page, heard, size, agent, press, bunkerScreen, signedIn: (pk, ms = 15000) => until(`localStorage.getItem('bmb:signer') === 'bunker' && !!window.nostr && !${CARD}`, ms).then(async (ok) => ok && (await js('window.nostr.getPublicKey()')) === pk) };
}

/** Tap "Choose a picture" and answer the phone's chooser with `path`. */
async function pickPicture(p, path) {
  await p.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const chosen = new Promise((r) => { const undo = p.on((m) => { if (m.method === 'Page.fileChooserOpened') { undo(); r(m.params.backendNodeId); } }); });
  await p.press(button('/^choose a picture$/i'));
  await p.send('DOM.setFileInputFiles', { files: [path], backendNodeId: await chosen });
}
const FOCUS_IN = `(document.activeElement !== document.body && ${CARD}.contains(document.activeElement))`;

/** Every place the page could keep or send `text`, but the field of the paste form. */
async function leaks(p, text) {
  const page = await p.js(`[location.href, document.title, document.documentElement.outerHTML, document.body.innerText, JSON.stringify(localStorage), JSON.stringify(sessionStorage), JSON.stringify(history.state)].join('\\n')`);
  return [...(page.includes(text) ? ['page'] : []), ...p.heard.filter((l) => l.includes(text) || l.includes(encodeURIComponent(text)))].map((l) => l.slice(0, 160));
}

const FAKE = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
const camera = (path) => [...FAKE, `--use-file-for-fake-video-capture=${path}`];

// ---- A. the scan ---------------------------------------------------------------
async function scanSignsIn(t, print) {
  print('\nA. The camera reads the code and signs in');
  const signer = await bunker({ answerAfterMs: 3000 });
  const p = await phone('good', camera(clip('good', signer.link)), { relay: signer.relay });
  const { js, until } = p;
  t.ok('the bunker screen opens', await p.bunkerScreen());
  t.ok('it has Paste, Scan and Connect', await js(`!!${button('/^paste$/i')} && !!${SCAN} && !!${button('/^connect$/i')}`));
  t.equal('no camera before the tap', await js('window.__cam.asked.length'), 0);
  // The listener's own sound: a tone from this page, playing as the show would.
  await js(`(async () => { const n = 8000, b = new Uint8Array(44 + n), v = new DataView(b.buffer);
    const s = (o, x) => [...x].forEach((c, i) => { b[o + i] = c.charCodeAt(0); });
    s(0, 'RIFF'); v.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, 'data'); v.setUint32(40, n, true);
    for (let i = 0; i < n; i++) b[44 + i] = 128 + 60 * Math.sin(i / 3);
    const a = window.__show = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' }))); a.loop = true; window.__pauses = 0;
    a.addEventListener('pause', () => { window.__pauses++; }); await a.play(); return 1; })()`);
  t.ok('the tap opens the camera', await p.press(SCAN));
  t.ok('the signer gets a connect', await (async () => { for (let i = 0; i < 100 && !signer.connects.length; i++) await wait(100); return signer.connects.length > 0; })());
  t.ok('the camera is off by then', !(await js(CAMERA_ON)));
  t.equal('it was asked for once', await js('window.__cam.asked.length'), 1);
  const want = await js('window.__cam.asked[0]');
  t.equal('with no audio track', want?.audio, false);
  t.equal('and for the back camera', want?.video?.facingMode, { ideal: 'environment' });
  t.ok('the screen says that it connects', await js(`!!${button('/^connecting/i')} && ${STATUS} === ''`));
  t.ok('signed in as the user of the bunker', await p.signedIn(signer.userPk));
  t.equal('the signer got ONE connect, with the secret of the link', signer.connects.map((c) => c.secret), [signer.secret]);
  t.equal('the sound never stopped', await js(`({ paused: window.__show.paused, pauses: window.__pauses })`), { paused: false, pauses: 0 });
  t.equal('the secret is not in the console, a request or the address', p.heard.filter((l) => l.includes(signer.secret)).concat((await js('location.href')).includes(signer.secret) ? ['address'] : []), []);

  print('   a link the signer refuses');
  signer.connects.length = 0; signer.refuse = true;
  await p.bunkerScreen();
  await p.press(SCAN);
  t.ok('the refusal shows on the paste form, as for a paste', await until(`/Invalid or used secret/.test(${CARD}?.innerText ?? '') && !!${SCAN}`, 20000), await js(`${CARD}?.innerText`));
  await wait(2000);
  t.equal('and nothing tries again', signer.connects.length, 1);
  t.ok('the camera is off', !(await js(CAMERA_ON)));
}

// ---- B. a wrong code, and every way out ------------------------------------------
async function wrongCodeAndWaysOut(t, print) {
  print('\nB. A wrong code, the ways out, a picture, the sizes');
  const signer = await bunker();
  const wrongSecret = `wrong${Math.random().toString(36).slice(2, 12)}`;
  const wrong = `nostrconnect://${getPublicKey(generateSecretKey())}?relay=${encodeURIComponent(signer.relay)}&secret=${wrongSecret}`;
  const p = await phone('wrong', camera(clip('wrong', wrong)), { relay: signer.relay });
  const { js, until } = p;
  const scanOn = async () => { await p.press(SCAN); return until(`${CAMERA_ON} && /^Wrong code/.test(${STATUS})`, 10000, 100); };
  await p.bunkerScreen();
  t.ok('one line says what to scan', await scanOn(), await js(STATUS));
  await wait(1000);
  t.ok('the camera stays on', await js(CAMERA_ON));
  t.equal('nothing is sent to the signer', signer.connects.length, 0);
  t.equal('the code is not kept, shown, logged or sent', await leaks(p, wrongSecret), []);

  for (const [w, h] of [[390, 844], [375, 667]]) {
    await p.size(w, h);
    await wait(400);
    const box = await js(`(() => { const c = ${CARD}, r = c.getBoundingClientRect(), v = c.querySelector('video').getBoundingClientRect();
      const small = [...c.querySelectorAll('[data-bunker-scan] button')].map((b) => { const q = b.getBoundingClientRect(); return [b.innerText, Math.round(q.width), Math.round(q.height)]; }).filter(([, bw, bh]) => bw < 44 || bh < 44);
      const words = [...c.querySelectorAll('[data-bunker-scan] button, [data-bunker-scan] p')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.innerText);
      return { sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth || c.scrollWidth > c.clientWidth, square: Math.abs(v.width - v.height) <= 2, videoInCard: v.top >= r.top && v.bottom <= r.bottom, small, words }; })()`);
    t.equal(`${w}x${h}: no overflow, a square picture that is all in view, targets of 44`, box, { sideways: false, square: true, videoInCard: true, small: [], words: [] });
    if (SHOTS) writeFileSync(join(SHOTS, `scanner-wrong-code-${w}x${h}.png`), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  }
  await p.size(390, 844);

  const off = async (label, ms = 3000) => t.ok(`${label}: the camera is off`, await until(`!(${CAMERA_ON})`, ms, 100));
  await p.press(button('/^stop camera$/i'));
  await off('Stop camera');
  t.ok('Stop camera: the paste form is back, with no old message', await js(`!!${SCAN} && !!${button('/^paste$/i')} && ${STATUS} === ''`));
  t.ok('Stop camera: focus stays in the dialog', await js(FOCUS_IN));
  await scanOn();
  await p.press(button('/Back/i'));
  await off('Back');
  t.ok('Back: the list shows', await js(`!!${button('/^Bunker URI/i')}`));
  await p.press(button('/^Bunker URI/i'));
  await wait(500);
  t.ok('and the screen opens again with the camera off', await js(`!!${SCAN} && !(${CAMERA_ON})`));
  await scanOn();
  await js(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); 1`);
  await off('the page goes to the background');
  await js(`delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); 1`);
  await wait(500);
  t.ok('back in front: the camera stays off until a tap, and one line says so', await js(`!(${CAMERA_ON}) && !!${SCAN} && /^The camera stopped/.test(${STATUS})`));
  await scanOn();
  await js(`window.__cam.tracks.at(-1).dispatchEvent(new Event('ended')); 1`);
  t.ok('a camera that the phone takes away says so', await until(`/^The camera stopped/.test(${STATUS}) && !!${SCAN}`, 3000, 100));
  await scanOn();
  await p.press(`${CARD}.querySelector('[data-modal-close]')`);
  await off('×');
  t.ok('×: the sheet is closed', await until(`!${CARD}`, 3000, 100));
  t.equal('no connect in all of this', signer.connects.length, 0);

  print('   a picture of the code');
  await p.bunkerScreen();
  await scanOn();
  await pickPicture(p, png('wrong', wrong));
  t.ok('a picture with a wrong code says so', await until(`/^No bunker:\\/\\/ QR code/.test(${STATUS})`, 8000, 100), await js(STATUS));
  t.ok('and the camera went off for the chooser', !(await js(CAMERA_ON)));
  const good = png('good', signer.link);
  await js(`window.__bitmap = window.createImageBitmap; window.createImageBitmap = async (...a) => { await new Promise((r) => setTimeout(r, 1000)); return window.__bitmap(...a); }; 1`);
  await pickPicture(p, good);
  t.ok('while a picture is read, one line says so', await until(`${STATUS} === 'Reading the picture…'`, 900, 50), await js(STATUS));
  await p.press(button('/Back/i'));
  await wait(2500);
  t.ok('Back while a picture is read: no connect after it', signer.connects.length === 0 && await js(`!!${button('/^Bunker URI/i')}`));
  await js(`window.createImageBitmap = window.__bitmap; 1`);
  await p.press(button('/^Bunker URI/i'));
  await scanOn();
  await pickPicture(p, good);
  t.ok('a picture of the link signs in', await p.signedIn(signer.userPk));
  t.equal('with one connect', signer.connects.length, 1);
}

// ---- C. no camera ------------------------------------------------------------------
async function refusedCamera(t, print) {
  print('\nC. A refused camera');
  const signer = await bunker();
  // A camera that exists, and a person who says no: with none in the machine
  // Chrome answers "not found" before it looks at the refusal.
  const p = await phone('refused', ['--use-fake-device-for-media-stream'], { ua: ANDROID, relay: signer.relay });
  const { js, until } = p;
  await p.send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'denied', origin: new URL(APP).origin });
  await p.bunkerScreen();
  await p.press(SCAN);
  t.ok('refused: one line says what to do', await until(`/^No camera access\\. Allow the camera/.test(${STATUS})`, 8000, 100), await js(STATUS));
  t.ok('the paste form is there', await js(`!!${SCAN} && !!${button('/^paste$/i')}`));
  if (SHOTS) writeFileSync(join(SHOTS, 'camera-refused-390x844.png'), Buffer.from((await p.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
  await p.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await p.press(button('/^choose a picture$/i'));
  await wait(300);
  t.ok('Choose a picture from there: the line and the focus stay', await js(`/^No camera access/.test(${STATUS}) && ${FOCUS_IN}`));
  await js(`(() => { const i = ${CARD}.querySelector('input[aria-label="bunker:// URI"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(signer.link)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await wait(200);
  signer.refuse = true;
  await p.press(button('/^connect$/i'));
  t.ok('a pasted link that fails shows its own error, not the camera line again', await until(`/Invalid or used secret/.test(${CARD}?.innerText ?? '') && !!${button('/^connect$/i')}`, 20000) && await js(`${STATUS} === ''`), await js(`${CARD}?.innerText`));
  await p.press(SCAN);
  await until(`/^No camera access/.test(${STATUS})`, 8000, 100);
  signer.connects.length = 0;
  await pickPicture(p, png('refused', signer.link));
  t.ok('a picture chosen from there connects, and its error shows alone', await until(`/Invalid or used secret/.test(${CARD}?.innerText ?? '') && !!${button('/^connect$/i')}`, 20000) && await js(`${STATUS} === ''`) && signer.connects.length === 1);
  t.ok('and the focus is still in the dialog', await js(FOCUS_IN), await js(`document.activeElement?.tagName`));
  signer.refuse = false;
  await p.press(button('/^connect$/i'));
  t.ok('and a pasted link signs in', await p.signedIn(signer.userPk));
}

async function noCamera(t, print) {
  print('\nD. No camera, a computer');
  // `getUserMedia` finds nothing: this browser gets no fake device, and a real
  // one on the machine is hidden from it.
  const p = await phone('none', ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=device-count=0'], { ua: ANDROID });
  const { js, until } = p;
  await p.bunkerScreen();
  await p.press(SCAN);
  t.ok('no camera: one line says to paste', await until(`${STATUS} === 'No camera found. Paste the link instead.'`, 8000, 100), await js(STATUS));

  await p.size(1280, 800, false);
  await p.agent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', 'Linux x86_64');
  await p.bunkerScreen();
  t.ok('a computer has Paste and Connect, and no Scan', await js(`!!${button('/^paste$/i')} && !!${button('/^connect$/i')} && !${SCAN} && !document.querySelector('[data-bunker-scan]')`));
  const policy = (await fetch(`${APP}/listen`)).headers.get('permissions-policy') ?? '';
  t.ok('the page allows the camera to this site only, and no microphone', /(^|, )camera=\(self\)(,|$)/.test(policy) && /microphone=\(\)/.test(policy), policy);
}

// Side by side, each with its own browser, and printed one after the other.
const parts = await Promise.all([scanSignsIn, wrongCodeAndWaysOut, refusedCamera, noCamera].map(async (run) => {
  const lines = [];
  const print = (l) => lines.push(l);
  const t = checker(print);
  try { await run(t, print); } catch (e) { t.fail(`${run.name} ran to its end`, e?.stack ?? String(e)); }
  return { lines, fails: t.fails, count: t.count };
}));
for (const { lines } of parts) console.log(lines.join('\n'));
const [count, fails] = ['count', 'fails'].map((k) => parts.reduce((n, p) => n + p[k], 0));
console.log(`\n${count - fails} of ${count} passed`);
await exit(fails ? 1 : 0);

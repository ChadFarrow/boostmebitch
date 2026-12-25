// Pins what the camera of the sign-in sheet may take: a bunker:// link and
// nothing else (lib/nostr/bunker-scan.ts), the reader that finds it, and the
// two settings a small edit can break with no error on a computer.
//
// Usage:
//   npm run check:bunkerscan
//
// WHY EACH PART IS HERE.
// 1. A camera reads whatever is in front of it. A scan that takes what a paste
//    takes sends `name@example.com` off a business card to example.com, and
//    calls a cut link a good one. `naive()` is that version
//    (`looksLikeBunkerInput`): it must fail the vectors marked with it, or they
//    stopped testing it.
// 2. No message may quote a code: a bunker:// link holds a one-time secret, and
//    a wrong code can be an nsec.
// 3. The reader is an exact pin. A bump that no longer reads the code Bunker46
//    draws (256 px, margin 2, error level M) shows only as "scan does nothing".
// 4. `camera=()` in Permissions-Policy, as it was, blocks every scan, and an
//    audio track moves iOS to its recording session and stops the show.
//
// The camera itself, one code = one connect, and that every way out stops the
// track are `npm run e2e:bunkerscan`.
import { readFileSync } from 'node:fs';
import { encodeQR } from 'qr';
import { decodeQR } from 'qr/decode.js';
import * as scan from '../lib/nostr/bunker-scan.ts';
import { importFreeProblems } from './import-free.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) { console.log(`  ok   ${label}`); return; }
  console.error(`  FAIL ${label}${detail ? `\n       ${detail}` : ''}`);
  failures++;
};
const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const HEX = 'a3'.repeat(32);
const LINK = `bunker://${HEX}?relay=wss%3A%2F%2Frelay.example.com&relay=wss%3A%2F%2Frelay2.example.com&secret=${'0f'.repeat(16)}`;
const UPPER = `bunker://${HEX.toUpperCase()}?relay=wss://r.example`;

// [what, the text of the code, the link it gives, does the paste rule take it too]
const VECTORS = [
  ['a bunker link with two relays and a secret', LINK, LINK, true],
  ['the same with a line end after it', `${LINK}\r\n`, LINK, true],
  ['uppercase hex', UPPER, UPPER, true],
  ['a bunker link with no relay (the connect has the error for it)', `bunker://${HEX}`, `bunker://${HEX}`, true],
  ['a name@domain address', 'name@example.com', null, true],
  ['a bunker link whose key is an npub', 'bunker://npub1qqqqqq?relay=wss://r.example', null, true],
  ['a bunker link with a short key', `bunker://${HEX.slice(1)}?relay=wss://r.example`, null, true],
  ['a bunker link with a long key', `bunker://${HEX}a?relay=wss://r.example`, null, true],
  ['a bunker link over 2000 characters', `${LINK}&x=${'y'.repeat(2000)}`, null, false],
  ['a nostrconnect link (the other direction)', `nostrconnect://${HEX}?relay=wss://r.example&secret=abc`, null, false],
  ['an nsec', `nsec1${'q'.repeat(58)}`, null, false],
  ['an npub', `npub1${'q'.repeat(58)}`, null, false],
  ['a web address that holds a bunker link', `https://evil.example/?u=${LINK}`, null, false],
  ['a script address', 'javascript:alert(1)//bunker://', null, false],
  ['an invoice', 'lnbc10u1pabcdef', null, false],
  ['an empty code', '', null, false],
];
// What a paste takes: `looksLikeBunkerInput` in lib/nostr/bunker.ts.
const naive = (text) => {
  const t = text.trim();
  if (!t || t.length > 2000) return false;
  return /^bunker:\/\//i.test(t) || /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(t);
};

console.log('scannedBunkerLink: what a scan takes');
for (const [what, text, want, pasteTakes] of VECTORS) {
  const got = scan.scannedBunkerLink(text);
  check(`${want === null ? 'refuses' : 'takes'} ${what}`, got === want, `got ${JSON.stringify(got)}`);
  if (naive(text) !== pasteTakes) check(`the paste rule ${pasteTakes ? 'takes' : 'refuses'} ${what}`, false);
}
check('the paste rule would take four codes that a scan refuses',
  VECTORS.filter(([, text, want]) => want === null && naive(text)).length === 4);

console.log('\nThe messages');
const errors = ['NotAllowedError', 'SecurityError', 'NotFoundError', 'OverconstrainedError', 'NotReadableError', 'AbortError', 'TypeError', undefined];
for (const name of errors) check(`${name}: names the paste field as the way on`, /paste the link/i.test(scan.cameraErrorText(name)), scan.cameraErrorText(name));
check('a refusal says where to allow the camera', /allow the camera/i.test(scan.cameraErrorText('NotAllowedError')));
check('each kind of failure has its own line', new Set(errors.map(scan.cameraErrorText)).size === 4);
check('a wrong code is told what to scan', /scan a bunker:\/\//i.test(scan.SCAN_WRONG_CODE));

console.log('\nThe reader');
/** The code as RGBA pixels, drawn as Bunker46 draws it: 256 px wide, a margin of 2. */
function picture(text, { invert = false } = {}) {
  const bits = encodeQR(text, 'raw', { ecc: 'medium', border: 2 });
  const side = 256;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const dark = bits[Math.floor((y * bits.length) / side)][Math.floor((x * bits.length) / side)];
      data.fill(dark !== invert ? 0 : 255, (y * side + x) * 4, (y * side + x) * 4 + 3);
    }
  }
  return { width: side, height: side, data };
}
const readOrNull = (img) => { try { return decodeQR(img); } catch { return null; } };
check('reads the code Bunker46 draws', readOrNull(picture(LINK)) === LINK);
check('reads it light on dark', readOrNull(picture(LINK, { invert: true })) === LINK);
check('finds nothing in an empty picture', readOrNull({ width: 256, height: 256, data: new Uint8ClampedArray(256 * 256 * 4).fill(255) }) === null);
check('is an exact pin in package.json', /^\d+\.\d+\.\d+$/.test(JSON.parse(source('package.json')).dependencies.qr));

console.log('\nBy source');
const policy = /key: 'Permissions-Policy',\s*value: '([^']*)'/.exec(source('next.config.mjs'))?.[1];
check('Permissions-Policy gives the camera to this site only, and nothing else to anyone',
  policy === 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), midi=(), hid=()', policy);
const scanner = source('components/nostr-auth/bunker-scanner.tsx');
check('the one camera request has no audio track',
  /getUserMedia\(\{\s*audio: false,/.test(scanner) && (scanner.match(/getUserMedia\(/g) ?? []).length === 1);
const code = [scanner, source('lib/nostr/bunker-qr.ts')].map((s) => s.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')).join('\n');
const leaks = code.match(/console\.|\bstorage\b|localStorage|sessionStorage|\bfetch\(|sendBeacon|XMLHttpRequest|WebSocket|history\.|\blocation\b/);
check('the scanner logs, stores and sends nothing', !leaks, String(leaks?.[0]));
const problems = importFreeProblems('lib/nostr/bunker-scan.ts');
check('lib/nostr/bunker-scan.ts is import-free', problems.length === 0, problems.join('\n'));

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll good.');

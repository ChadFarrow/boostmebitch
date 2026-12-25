// What the camera of the sign-in sheet may take, and what it says when it takes
// nothing (Chad, 2026-12-24: "maybe we just put like a scan button there").
//
// IMPORT-FREE, so `check:bunkerscan` runs these functions under plain Node.
//
// THE TEXT OF A CODE IS NEVER REPEATED: no message here quotes it, and no
// caller may log it. A bunker:// link holds a one-time secret, and a wrong code
// can be an nsec.

/** The link, trimmed, when a scanned code holds a `bunker://` link; else null.
 *
 *  Narrower than `looksLikeBunkerInput` (./bunker.ts) on purpose. A paste may
 *  also be `name@example.com`, which sends that name to `example.com`; a camera
 *  reads whatever is in front of it, so it takes one thing. Only the shape is
 *  tested: `loginWithBunker` parses the rest and has the errors for it. */
export function scannedBunkerLink(text: string): string | null {
  const t = text.trim();
  return t.length <= 2000 && /^bunker:\/\/[0-9a-f]{64}(\?|$)/i.test(t) ? t : null;
}

export const SCAN_HINT = 'Point it at the bunker:// QR code.';
export const SCAN_WRONG_CODE = 'Wrong code. Scan a bunker:// QR code.';
export const SCAN_READING = 'Reading the picture…';
export const SCAN_NO_CODE_IN_PICTURE = 'No bunker:// QR code in that picture.';
export const SCAN_READER_FAILED = 'The code reader did not load. Check your connection and tap Scan again.';
export const SCAN_CAMERA_LOST = 'The camera stopped. Tap Scan to start it again.';

/** One line for a camera that did not open, by the name of the `getUserMedia`
 *  error. Each one ends in something the person can do now. */
export function cameraErrorText(name: string | undefined): string {
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'No camera access. Allow the camera for this site in your browser settings, or paste the link.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera found. Paste the link instead.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera did not start. Close other apps that use it and tap Scan again, or paste the link.';
    default:
      return 'The camera does not work in this browser. Paste the link instead.';
  }
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { loadQrReader, readQrFromPicture, readQrFromVideo } from '@/lib/nostr/bunker-qr';
import {
  cameraErrorText,
  scannedBunkerLink,
  SCAN_CAMERA_LOST,
  SCAN_HINT,
  SCAN_NO_CODE_IN_PICTURE,
  SCAN_READER_FAILED,
  SCAN_READING,
  SCAN_WRONG_CODE,
} from '@/lib/nostr/bunker-scan';

/** How often a frame is read. A read takes some 10 ms, and one good frame is enough. */
const READ_EVERY_MS = 120;

/**
 * The camera half of the "Bunker URI" screen, phones and tablets only: it reads
 * a `bunker://` QR code off another screen and hands the link to the same
 * connect as a paste (docs/signers.md, "Scan a bunker:// link").
 *
 * It stays mounted while that screen shows, with the camera off, because the
 * picture chooser can hide the page, which stops the camera, and its answer
 * must still find its `<input>`.
 */
export function BunkerScanner({ open, busy, onOpenChange, onLink }: {
  /** The camera is on, or on its way. The modal owns it: Back and Paste turn it off. */
  open: boolean;
  /** A connect is running, from here or from the paste field. */
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called ONCE per scan, with the camera already off. */
  onLink: (link: string) => void;
}) {
  // The one line under the camera: what is wrong with the code in view, why the
  // last scan ended, or that a picture is being read.
  const [note, setNote] = useState<string | null>(null);
  const [was, setWas] = useState({ open, busy });
  const boxRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  if (open !== was.open || busy !== was.busy) {
    setWas({ open, busy });
    // A new scan and a connect both make the line old. It must not come back
    // under the error of a link that was pasted after it.
    if ((open && !was.open) || (busy && !was.busy)) setNote(null);
  }
  const shown = open || note !== null;
  // Each switch takes the pressed button away, and focus on a control that is
  // gone falls to <body>, outside the dialog's Escape and Tab trap. So the
  // dialog takes it, as after a tap that opens it (<ModalShell>): when the
  // camera opens over the paste field, and when this block goes with the focus.
  useEffect(() => {
    const box = boxRef.current;
    const card = box?.closest<HTMLElement>('[role="dialog"]');
    if (!shown || !box || !card) return;
    if (open) card.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      if (!at || at === document.body || box.contains(at)) card.focus({ preventScroll: true });
    };
  }, [open, shown]);

  // A picture takes a moment to read. Back, a new scan or a connect that started
  // in that moment makes its answer too late: it may not start another connect.
  const turn = useRef(0);
  useEffect(() => () => { turn.current++; }, [open, busy]);

  const close = (why: string | null) => { setNote(why); onOpenChange(false); };
  const take = (link: string) => { setNote(null); onLink(link); };

  async function onPicture(file: File | undefined) {
    if (!file) return;
    const mine = ++turn.current;
    setNote(SCAN_READING);
    let text: string | null = null;
    let failed = false;
    try {
      const decode = await loadQrReader();
      // The read holds the page for up to two seconds: let the line show first.
      await new Promise((r) => setTimeout(r, 50));
      text = await readQrFromPicture(decode, file);
    } catch {
      failed = true;
    }
    if (mine !== turn.current) return;
    if (failed) { setNote(SCAN_READER_FAILED); return; }
    const link = text && scannedBunkerLink(text);
    if (link) take(link);
    else setNote(SCAN_NO_CODE_IN_PICTURE);
  }

  return (
    // `sr-only`, not `hidden`, with nothing to show: a screen reader speaks a
    // status line only when it was there, empty, before its text.
    <div ref={boxRef} data-bunker-scan={open ? 'on' : 'off'} className={shown ? 'flex flex-col gap-2' : 'sr-only'}>
      {open && <Camera onLink={take} onWrongCode={() => setNote(SCAN_WRONG_CODE)} onEnd={close} />}
      <p role="status" className={`text-[11px] ${note && note !== SCAN_READING ? 'text-nostr/80' : 'text-muted'}`}>{note ?? (open ? SCAN_HINT : '')}</p>
      {shown && (
        <div className="flex gap-2">
          <button
            type="button"
            // The camera goes off first: the phone's own chooser offers "Take Photo".
            // With the camera off this block shows a message only: that stays, or
            // the button would hide itself with the focus on it.
            onClick={() => { if (open) close(null); fileRef.current?.click(); }}
            className="btn-ghost flex-1 min-h-11 text-[11px] py-1 px-3"
          >
            Choose a picture
          </button>
          {open && (
            <button type="button" onClick={() => close(null)} className="btn-ghost flex-1 min-h-11 text-[11px] py-1 px-3">
              Stop camera
            </button>
          )}
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        aria-label="A picture of the bunker:// QR code"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ''; // the same picture may be chosen again
          void onPicture(file);
        }}
      />
    </div>
  );
}

/**
 * The live camera. MOUNTED IS ON, UNMOUNTED IS OFF: every way out of the scan
 * (Back, ×, Cancel, a link that was read, a sign-in by another path) unmounts
 * it, and the effect's cleanup stops the track, so the phone's green dot goes
 * out. A page that goes to the background ends the scan too.
 */
function Camera({ onLink, onWrongCode, onEnd }: {
  onLink: (link: string) => void;
  onWrongCode: () => void;
  onEnd: (why: string | null) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [live, setLive] = useState(false);
  const on = useRef({ onLink, onWrongCode, onEnd });
  useEffect(() => { on.current = { onLink, onWrongCode, onEnd }; });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // `over` is the latch: nothing below may report, read or connect after it.
    let over = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const canvas = document.createElement('canvas');

    const stop = () => {
      over = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      stream?.getTracks().forEach((t) => t.stop());
      video.srcObject = null;
      canvas.width = 0; // the last frame goes now, not at the next collection
    };
    const end = (why: string | null) => {
      if (over) return;
      stop();
      on.current.onEnd(why);
    };
    // Only once the camera runs: a permission prompt that hides the page must
    // not cancel the question it asks. `start` looks again when it is answered.
    const onHide = () => { if (document.hidden && stream) end(SCAN_CAMERA_LOST); };
    document.addEventListener('visibilitychange', onHide);

    async function start(videoEl: HTMLVideoElement) {
      const reader = loadQrReader();
      reader.catch(() => { /* reported below, once the camera answered */ });
      try {
        // NO AUDIO TRACK, EVER: asking for one moves iOS to its recording audio
        // session, which stops the show that is playing.
        const got = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        stream = got;
        if (over) { got.getTracks().forEach((t) => t.stop()); return; }
        if (document.hidden) { end(SCAN_CAMERA_LOST); return; }
        // The phone took the camera away (a call, another app).
        got.getTracks().forEach((t) => { t.onended = () => end(SCAN_CAMERA_LOST); });
      } catch (e) {
        // With no secure page there is no `mediaDevices` at all: a TypeError,
        // which `cameraErrorText` answers as "this browser".
        end(cameraErrorText((e as { name?: string } | null)?.name));
        return;
      }
      videoEl.srcObject = stream;
      videoEl.play().catch(() => { /* stopped while it started */ });
      try {
        const decode = await reader;
        if (over) return;
        setLive(true);
        timer = setInterval(() => {
          const text = readQrFromVideo(decode, canvas, videoEl);
          if (text === null) return;
          const link = scannedBunkerLink(text);
          if (!link) { on.current.onWrongCode(); return; }
          // ONE CODE, ONE ATTEMPT. The code stays in view and a bunker link
          // works once, so the camera is off before the connect starts.
          stop();
          on.current.onLink(link);
        }, READ_EVERY_MS);
      } catch {
        end(SCAN_READER_FAILED);
      }
    }
    void start(video);
    return stop;
  }, []);

  return (
    <div className="relative mx-auto aspect-square w-full max-w-[60dvh] overflow-hidden border border-bone/15 bg-ink">
      {/* `muted` and `playsInline`, or iOS opens its own full-screen player. */}
      <video ref={videoRef} muted playsInline aria-label="Camera picture" className="h-full w-full object-cover" />
      <div aria-hidden className="absolute inset-[12%] border-2 border-bolt/80" />
      {!live && <p className="absolute inset-0 flex items-center justify-center text-[11px] text-muted">Starting the camera…</p>}
    </div>
  );
}

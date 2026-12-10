/**
 * A page's description, ONE SHORT LINE ON A PHONE.
 *
 * The Music and Podcasts pages open with a switch, a big title and a two- to
 * four-line description, and on a small phone that pushed the first row off the
 * screen: at 320 x 568 with the player open, Music › New showed no album at all
 * (UI review, 2026-12-08, finding 2). Below `sm:` the page shows `phone`, at
 * most 34 characters so it fits one line at 320px (288px of `text-sm` mono);
 * from `sm:` it shows the full sentence, as before. CSS only, so the server's
 * HTML is the same for every width and nothing moves after hydration.
 * `display: none` hides the other half from a screen reader too, so it reads
 * one sentence, not both.
 *
 * Not "hidden after the first visit", the review's other option: that needs a
 * new stored key, and a page whose first row moves between visits.
 */
export function PhoneShort({ phone, children }: { phone: string; children: React.ReactNode }) {
  return (
    <>
      <span data-phone-short className="sm:hidden">{phone}</span>
      <span className="hidden sm:inline">{children}</span>
    </>
  );
}

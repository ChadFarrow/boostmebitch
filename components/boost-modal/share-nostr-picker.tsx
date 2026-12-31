'use client';
import { storage, type ShareNostrAs } from '@/lib/storage';
import { BRAND, type Brand } from '@/lib/brand';
import { hasAnyWallet } from '@/lib/v4v/wallets';

// The "Share boost on Nostr" chooser, shared by BoostModal and BoostAllModal.
//
// Signed in with Nostr the user gets an explicit three-way pick: post signed
// by their OWN key, post via the SITE's Nostr identity (server-signed, same
// path signed-out boosts use), or don't post at all. Rendered as one compact
// pill row (same pattern as BoostAllModal's "Pay via" rail picker) with a
// single description line for the selected option — three stacked radios with
// permanent descriptions ate too much of the modal. Signed out there are only
// two real outcomes (site key or nothing), so the original checkbox stays.
//
// State lives in the parent (share on/off + shareAs), matching how the old
// inline checkbox worked; the parent persists both via lib/storage.ts.

interface Props {
  signedIn: boolean;
  share: boolean;
  shareAs: ShareNostrAs;
  onShareChange: (v: boolean) => void;
  onShareAsChange: (v: ShareNostrAs) => void;
  /** Subject for the descriptions: "A public note" / "One summary note". */
  noteNoun: string;
  /**
   * The brand whose site account posts the note when the site signs it —
   * Buddy's for a song from a playlist BMB hosts on the Buddy origin
   * (`noteBrandFor`), so the line
   * names the account that will actually sign. Defaults to this deploy's.
   */
  brand?: Brand;
}

type ShareMode = ShareNostrAs | 'off';

/** The three outcomes of a boost for a signed-in person, each with what it does: here and on
 *  Settings › Nostr, so the two can never say different things. */
export function shareNostrOptions(noteNoun: string, brand: Brand = BRAND): { value: ShareMode; label: string; desc: string }[] {
  return [
    {
      value: 'self',
      label: 'My feed',
      desc: `${noteNoun} posted to your feed, signed with your key.`,
    },
    {
      value: 'site',
      label: 'Anonymous',
      // Never MORE lines than "My feed"'s desc, so flipping options does not
      // move the modal: measured under `boostmebuddy.com`, both take 2 lines at
      // 390 px and 1 at 1280 px (e2e:sitestamp section 9). The budget is PIXELS,
      // not characters: the two brand domains are both 16 characters, but `uddy`
      // sets wider than `itch`, so `boostmebuddy.com` is the longer of the two
      // on screen. Measure this line under the BUDDY brand, or the measurement
      // proves nothing about the deploy that can actually wrap. The noun is
      // dropped to make room for the stamp's cost (lib/site-stamp.ts): 1% of
      // the boost (Chad, 2026-11-17), in the place of his "1 sat plus a small
      // network fee". "+ a small network fee" took a second line at 1280 px.
      desc: `Posted by ${brand.domain}, not your npub: 1% of the boost + network fee.`,
    },
    {
      value: 'off',
      label: "Don't post",
      desc: 'Lightning only — nothing posted publicly.',
    },
  ];
}

/**
 * Until 2026-12-24 this choice hid the name on streamed sats too, so "Anonymous" can be read as
 * covering them (docs/streaming.md, "Whose name a streamed payment carries"). Only for somebody
 * who can stream: streaming on, for all shows or for one, and a wallet.
 */
export function StreamedSatsNote({ anonymous }: { anonymous: boolean }) {
  if (!anonymous || !hasAnyWallet() || !(storage.streaming.isOn() || storage.streaming.showsExplicitlyOn() > 0)) return null;
  return (
    <div className="text-[11px] text-muted leading-relaxed" data-streamed-sats-note>
      The name on streamed sats has its own choice, in Settings, Wallet and payments.
    </div>
  );
}

export function ShareNostrPicker({
  signedIn, share, shareAs, onShareChange, onShareAsChange, noteNoun, brand = BRAND,
}: Props) {
  if (!signedIn) {
    return (
      <label
        className={`card flex items-start gap-3 p-3 cursor-pointer transition ${
          share ? '!border-nostr/60' : ''
        }`}
      >
        <input
          type="checkbox"
          checked={share}
          onChange={(e) => onShareChange(e.target.checked)}
          className="accent-nostr mt-0.5"
        />
        <div className="flex-1 min-w-0 break-words text-xs">
          <div className="text-bone flex items-center gap-2">
            <span className={share ? 'text-nostr' : 'text-muted'}>◆</span>
            Share boost on Nostr
          </div>
          <div className="text-muted mt-0.5 leading-relaxed">
            {/* The site signs only a note whose stamp was paid: 1% of the
                boost, at least 1 sat (lib/site-stamp.ts; Chad, 2026-11-17). */}
            {share
              ? `${noteNoun} posted from ${brand.domain}'s Nostr account, for 1% of the boost (at least 1 sat) plus a small network fee after the boost.`
              : 'Lightning only — nothing posted publicly.'}
          </div>
        </div>
      </label>
    );
  }

  const mode: ShareMode = share ? shareAs : 'off';
  const options = shareNostrOptions(noteNoun, brand);
  const selected = options.find((o) => o.value === mode) ?? options[0];
  function select(value: ShareMode) {
    if (value === 'off') {
      onShareChange(false);
    } else {
      onShareChange(true);
      onShareAsChange(value);
    }
  }

  return (
    <div className={`card p-3 space-y-1.5 transition ${share ? '!border-nostr/60' : ''}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`text-xs ${share ? 'text-nostr' : 'text-muted'}`}>◆</span>
        <span className="text-xs text-bone">Share on Nostr</span>
        <div className="flex gap-1.5 flex-wrap sm:ml-auto">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              onClick={() => select(o.value)}
              aria-pressed={mode === o.value}
              className={`btn-ghost !px-2.5 !py-1 text-[11px] ${
                mode === o.value ? '!border-nostr text-nostr' : ''
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>
      <div className="text-[11px] text-muted leading-relaxed">{selected.desc}</div>
      {/* A line of its own and not part of `desc`, which must not grow. */}
      <StreamedSatsNote anonymous={mode === 'site'} />
    </div>
  );
}

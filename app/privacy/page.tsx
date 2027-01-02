import type { Metadata } from 'next';
import Link from 'next/link';
import { IS_ALPHA, OWN_RELAY, PLACE_SYNC, SETTINGS_SITE, SITE_STAGE } from '@/lib/beta';
import { BRAND, BRANDS } from '@/lib/brand';
import { NOSTR_PLAYLISTS_ON, NOSTR_PLAYLIST_POINTERS_ON } from '@/lib/nostr-playlists-flag';

// Required for Google OAuth app verification: the privacy policy has to be
// hosted on the same domain as the homepage, linked FROM the homepage, and the
// identical URL entered on the OAuth consent screen. See the Google onboarding
// section in CLAUDE.md.
//
// Keep this page factually tied to what the code actually does. Every claim
// below is checkable against the source, and several of them (we never receive
// your name or email; we cannot decrypt your backup) are only true because of
// specific implementation choices — if those change, this page has to change
// with them.

export const metadata: Metadata = {
  title: `Privacy Policy — ${BRAND.displayName}`,
  description:
    `What ${BRAND.displayName} stores, what it sends, and what it deliberately never receives.`,
};

const UPDATED = '2 January 2027';

/** Can a person send a playlist to Nostr on this site? */
const PLAYLISTS_TO_NOSTR = NOSTR_PLAYLISTS_ON || NOSTR_PLAYLIST_POINTERS_ON;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-display text-lg text-bolt">{title}</h2>
      <div className="flex flex-col gap-2 text-sm leading-relaxed text-bone/90">{children}</div>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <main className="max-w-2xl mx-auto px-safe py-10 flex flex-col gap-8 pt-[calc(2.5rem+env(safe-area-inset-top))]">
      <div className="flex flex-col gap-2">
        {/* `py-1.5` is a TOUCH TARGET — this is the page's only way back, and
            at text-xs with no vertical padding it was a 16px-tall box. */}
        <Link href="/" className="text-xs text-muted hover:text-bone w-fit py-1.5">
          ← back to {BRAND.displayName}
        </Link>
        <h1 className="headline text-3xl">Privacy Policy</h1>
        <p className="text-xs text-muted">Last updated {UPDATED}</p>
      </div>

      <Section title="The short version">
        <p>
          {BRAND.displayName} has no user accounts, no analytics, and no tracking.{' '}
          {!OWN_RELAY && 'There is no database of users, because there are no users to put in one. '}
          What identifies you lives in your own browser, your own Nostr identity, or your own
          Lightning wallet.
        </p>
        {OWN_RELAY && (
          <p>
            If you sign in with Nostr, our own Nostr relay keeps a copy of your podcast posts, your
            favorites{PLACE_SYNC ? ', your settings and, if you turned it on, your place in an episode' : ' and your settings'},
            under your public Nostr key. “Servers we do talk to” says
            what it keeps, and what we cannot read.
          </p>
        )}
        <p>
          If you sign in with Google, we use it as encrypted storage, not as an identity
          provider. We never receive the name, email address, or photo of your Google account.
        </p>
      </Section>

      <Section title="What we never receive">
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li>The name, email address, or photo of your Google account.</li>
          <li>Your Nostr private key.</li>
          <li>Your PIN.</li>
          <li>Your Lightning wallet credentials.</li>
        </ul>
        <p>
          The Google sign-in requests exactly two scopes: <code>openid</code> and{' '}
          <code>drive.appdata</code>. Neither one grants access to your name or email, and we
          do not request the scopes that would.
        </p>
      </Section>

      <Section title="Google sign-in and Google Drive">
        <p>
          Signing in with Google is optional. It exists for people who want to use Nostr but
          have no Nostr key yet. When you use it:
        </p>
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li>
            A Nostr key is generated <strong>locally, at random, in your browser</strong>.
            Nothing about it is derived from your Google account.
          </li>
          <li>
            That key is encrypted with a key derived from <strong>your PIN</strong>, which
            never leaves your device and which we never see or store.
          </li>
          <li>
            Only the resulting <strong>encrypted blob</strong> is uploaded to your Google
            Drive, into the hidden <code>appDataFolder</code> — a private space only this app
            can read. It is not visible in your normal Drive files and counts against no
            visible storage.
          </li>
          <li>
            Your Google account ID (the <code>sub</code> claim) is used only as salt for that
            encryption. It is held in memory for the duration of sign-in and is never written
            to disk or transmitted to us.
          </li>
        </ul>
        <p>
          We cannot decrypt your backup. Neither can Google. Only someone with both your
          Google account and your PIN can. This also means that{' '}
          <strong>if you forget your PIN, that account cannot be recovered by anyone</strong>,
          including us.
        </p>
        <p>
          {BRAND.displayName}&apos;s use and transfer of information received from Google APIs
          adheres to the{' '}
          <a
            href="https://developers.google.com/terms/api-services-user-data-policy"
            className="underline hover:text-bolt"
            target="_blank"
            rel="noopener noreferrer"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
      </Section>

      <Section title="What stays on your device">
        <p>
          App settings, favorites, mute lists, your sent-boost log, wallet connection details,
          and — if you used Google sign-in — your encrypted Nostr key all live in your
          browser&apos;s local storage and IndexedDB. {!OWN_RELAY && 'None of it is sent to us. '}
          Clearing your browser data for this site removes it.
        </p>
        {OWN_RELAY && (
          <p>
            When you are signed in, the app&apos;s own Nostr relay also keeps a copy of some of what
            you have on Nostr (see “Servers we do talk to”). Clearing your browser does not remove
            that copy. Nothing else of it is sent to us.
          </p>
        )}
        <p>
          When you scan a bunker:// QR code to sign in, the camera picture is read on your device.
          It is not stored and not sent.
        </p>
      </Section>

      <Section title="What goes to Nostr by itself">
        <p>
          While you are signed in with Nostr, some of it is also saved to your Nostr relays, a
          moment after you change it and signed with your key: your mute list, which your other
          Nostr apps use too; your favorites, public or private as you choose; and, encrypted so
          that only you can read them, your app settings and your wallet backups.
        </p>
        {SETTINGS_SITE && (
          <p>
            Your app settings are how the app looks and works for you: for example the theme, the
            speeds, the amounts, your “From” name, which wallet pays, and the shows that you gave a
            speed or an order of their own. They are the same on every device where you sign in with
            this account{SITE_STAGE ? ' and use this test version. ' : '. Another site of ours where you use the same account shares them. '}
            Others cannot read them, but they can see when they change. A signer that asks you each
            time is asked only after a press of yours, such as SYNC NOW. Streaming sats on or off stays on each device.
          </p>
        )}
        <p>
          Settings, Nostr lists all of it. You can turn My mutes and My settings off there: the app
          then neither reads nor sends them on that device, and what is on Nostr already stays.
          For My settings, REMOVE FROM NOSTR under “Copies on Nostr” replaces the copy with an
          empty one.{SETTINGS_SITE && ' Your choice about your favorites stays there, and so can the name of the wallet that you used last with an older version of the app.'}
        </p>
        {PLACE_SYNC && (
          <p>
            “My place in an episode”, also there, is off until you turn it on. Then the app saves
            what you listen to, and where you are in it, about every two minutes while you listen
            and when you pause. Your other devices with the switch on ask you before they pick it
            up, also on another site of ours with the same account. Others cannot read it, but they
            can see when you listen. While My settings is on, the switch can come on by itself on
            your other devices too, when their signer does not ask you each time. With the switch
            off, REMOVE FROM NOSTR replaces the saved place with an empty one.
          </p>
        )}
        <p>
          The Spark wallet backup has a switch there too. Off: this device sends no backup. A
          backup that is on Nostr already stays, and still opens your wallet. After the app has
          shown you the words of the wallet, REMOVE BACKUP FROM NOSTR replaces it with an empty
          one. A relay that does not take the change can keep the old one, which only your key
          opens. Each of {PLACE_SYNC ? 'the other' : 'these'} switches is for one account on one device.
        </p>
        <p>
          When you create an account with Google, the last screen has a box, ticked at first. With
          it, a starter profile (a made-up name and picture) and the encrypted backup of your new
          wallet go to Nostr. Without it, nothing goes out, and this device sends no wallet backup
          until you turn it on.
        </p>
        {IS_ALPHA && (
          <p>
            “What I post to Nostr”, in Settings, Nostr, sets your boosts, your streamed sats and the
            playlists you save at once, and “Fine tune” sets each of them. A boost goes to your feed
            until you choose something else. Streamed sats and playlists go nowhere until you choose.
            With My feed for streamed sats, each streamed payment makes a public record, signed with
            your key: what you listened to, when, what you paid, and the name on your boosts. With
            Anonymous, {BRAND.domain} signs
            it: what was paid, where you heard it (the show, episode or playlist), how much and
            when, with no name and no key of yours. For that your browser asks our server, which
            sees your IP address, as with any web request. A record does not show in a timeline, but
            anyone can look it up, and it cannot be taken back. Not signed in, the same page has only
            the choice for streamed sats, Anonymous or None, and it starts on None.
          </p>
        )}
      </Section>

      <Section title="What is public by design">
        <p>
          Nostr is a public protocol. Anything you publish through this app — boost notes,
          comments, your profile, your follow list, your public mutes — is broadcast to Nostr
          relays, most of them operated by third parties, where it is readable by anyone and may be copied,
          cached, and rebroadcast indefinitely. Deletion requests exist in Nostr but relays
          honor them at their own discretion.{' '}
          <strong>Treat anything you publish as permanent and public.</strong>
        </p>
        <p>
          Lightning payments go directly from your wallet to the recipient. We do not route,
          hold, or take a cut of any payment. Boost metadata you choose to send (your typed
          &ldquo;from&rdquo; name, your message) travels with the payment to the recipient.
        </p>
      </Section>

      <Section title="Servers we do talk to">
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li>
            <strong>Podcast Index</strong> — podcast search and feed data is proxied through
            our server so that API credentials never reach your browser. Those requests carry
            your search terms and, as with any web request, your IP address.
          </li>
          <li>
            <strong>Nostr relays, Lightning services, podcast hosts, and artwork hosts</strong>{' '}
            — contacted directly by your browser, and each will see your IP address. We do not
            control these third parties.
          </li>
          <li>
            <strong>The site owner&apos;s Nostr relay</strong> (chadf.nostr1.com) — when you post
            a boost note, your browser also sends it there. It sees the note and your IP
            address, also when you post as Anonymous and when it does not keep the note.
          </li>
          {OWN_RELAY && (
            <li>
              <strong>The app&apos;s own Nostr relay</strong> ({OWN_RELAY.replace('wss://', '')}) —
              when you post about a podcast to Nostr, your browser also sends the post there: a boost
              note, a comment, a reply, a quote{PLAYLISTS_TO_NOSTR ? ', a like or a playlist' : ' or a like'}{IS_ALPHA && ', and also a clip or a record of streamed sats'}.
              A boost note goes with a public record of the amount, also when you post as Anonymous.
              Your browser also reads such posts from there. It connects to the relay on each page
              that reads from Nostr, also when you are signed out. The relay sees your IP address.
              It keeps it only in memory, for a day at most, to stop
              floods, and never writes it to a disk or a log.
              <span className="mt-2 block">
                {BRAND.id === 'buddy'
                  ? 'The address has the name of our other site, because the same people run both sites. Both use this one relay.'
                  : `Our other site, ${BRANDS.buddy.displayName}, uses the same relay. The same people run both sites.`}
              </span>
              <span className="mt-2 block">
                If you are signed in, the relay also keeps a copy of what you have on Nostr: your
                favorites and your settings
                {PLACE_SYNC && ', and, if you turned it on, your place in an episode'}
                {IS_ALPHA && ', and, if you turned them on, your bookmarks and your queue'}.
                Lists that are encrypted stay encrypted: we cannot read them. Anyone who asks the
                relay can see that your account has such a list, how big it is and when it changed.
                That is the same on every Nostr relay. Public favorites are public here too. Your
                wallet backups do not go there. Your lists and an Anonymous boost
                {IS_ALPHA && ' or record of streamed sats'} go over the same connection, so the relay
                could see that they belong together. That is also the same on every Nostr relay.
              </span>
              <span className="mt-2 block">
                When you remove something from Nostr, the relay deletes it, and it is gone from our
                backups after 14 days at most. If the relay cannot be reached at that moment, the
                app removes it from there the next time you open it on the same device,
                signed in to the same account.
              </span>
              <span className="mt-2 block">
                About once an hour, the relay itself asks a few other Nostr relays for newer versions
                of the lists it keeps, and for deletions. So its copy can also change when another
                app of yours changes a list.
              </span>
              <span className="mt-2 block">
                When too few relays answer, your browser asks our server for the public profiles (name
                and picture) of people on the page, and for yours if this device does not have it.
              </span>
            </li>
          )}
          <li>
            <strong>The live chat gateway</strong> — when you open the player on a live show
            that has an IRC chat, your browser connects to our chat gateway to show the
            messages, and it sees your IP address. Only when you press JOIN does it pass that
            address and your nick to the IRC network (ZeroNode), which is public.
          </li>
          <li>
            <strong>Google</strong> — only if you use Google sign-in, and only as described
            above.
          </li>
        </ul>
        <p>
          The site is hosted on Vercel, which keeps standard server logs. We do not run
          analytics, advertising, or third-party tracking scripts.
        </p>
      </Section>

      <Section title="Deleting your data">
        <ul className="list-disc pl-5 flex flex-col gap-1">
          <li>
            <strong>Local data</strong> — sign out, or clear site data in your browser. Signing
            out of a Google-created account erases that key from the browser permanently.
          </li>
          <li>
            <strong>Your Google Drive backup</strong> — in Google Drive, open{' '}
            <em>Settings → Manage apps</em>, find this app, and choose{' '}
            <em>Delete hidden app data</em>. You can also revoke the app entirely at{' '}
            <a
              href="https://myaccount.google.com/permissions"
              className="underline hover:text-bolt"
              target="_blank"
              rel="noopener noreferrer"
            >
              myaccount.google.com/permissions
            </a>
            .
          </li>
          <li>
            <strong>Published Nostr events</strong> — cannot be reliably deleted, as described
            above.
          </li>
        </ul>
      </Section>

      <Section title="Children">
        <p>
          This app is not directed at children under 13, and we do not knowingly collect
          information from them.
        </p>
      </Section>

      <Section title="Changes and contact">
        <p>
          If this policy changes materially, the date at the top of this page changes with it.
        </p>
        <p>
          Questions: <a href="mailto:chad.farrow@gmail.com" className="underline hover:text-bolt">chad.farrow@gmail.com</a>
        </p>
      </Section>
    </main>
  );
}

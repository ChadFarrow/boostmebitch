import type { Episode, Podcast } from '../types';
import { downloadEpisodeId, downloadFeedId } from '../util';

/**
 * The metadata half of a download. The bytes live in the Cache API
 * (`downloads-cache.ts`), or as parts in `BmbDownloadPartsDB`
 * (`downloads-parts.ts`) when the record says `store: 'parts'`; this is
 * everything needed to render a row, rebuild a real {@link Episode} and hand it
 * to `play()`.
 *
 * WHY ITS OWN DATABASE, AND NOT `bmb:*` localStorage. A `DownloadRecord` can
 * carry a whole value block and a `valueTimeSplits` array, and there can be
 * hundreds of them; localStorage is a few megabytes for the entire origin and
 * `safeSet`'s eviction ladder would be actively wrong here — evicting a
 * download's metadata orphans real bytes on disk. It is also a deliberate
 * SIBLING of anything else this app stores, so a future version bump elsewhere
 * can never take the download library with it.
 *
 * PERSISTENCE INVARIANT: `DB_NAME`, `DB_VERSION` and `STORE` are on-disk
 * identifiers. Renaming any of them does not migrate anything — it points the
 * app at a database nothing ever wrote, so every existing download reads back as
 * never having existed while its bytes sit in the cache, unreachable and
 * uncountable. `DB_VERSION` may only be raised with an ADDITIVE
 * `onupgradeneeded`; never `deleteObjectStore`. Adding a field to
 * `DownloadRecord` needs no bump at all, because IndexedDB stores whole objects.
 */
const DB_NAME = 'BmbDownloadsDB';
const DB_VERSION = 1;
const STORE = 'downloads';

export interface DownloadRecord {
  /** `downloadKey(enclosureUrl)` — also the Cache API key for the bytes. */
  key: string;
  /** The URL the bytes came from, kept so a row can fall back to streaming. */
  enclosureUrl: string;
  enclosureType?: string;
  /**
   * The episode's MAIN file, when the bytes are not it: a video whose audio file was
   * downloaded in its place (`episodeSound`). Without it a row from disk would come back as
   * another item, an audio episode with no 📺 Video and with the MP3 as its enclosure.
   */
  mainFile?: { url: string; type?: string; length?: number };
  /** What was actually stored, measured. This is the number `/downloads` totals. */
  sizeBytes: number;
  /** What the FEED claimed, kept only so a re-download can pre-check the quota. */
  enclosureLength?: number;
  createdAt: number;

  // --- enough to rebuild an Episode + Podcast and play it -------------------
  itemGuid?: string;
  /**
   * The item's OWN parent feed guid, never the guid of whatever feed listed it.
   *
   * A `musicL` playlist lists tracks that live in hundreds of other feeds, so
   * copying the container's guid here would record a fact about the playlist as
   * a fact about the track — and this field is what a boost from the downloads
   * page resolves its payee against. `containerIsParent` in the component that
   * creates the record is the discriminator; see the note on
   * `<FavEpisodeHeart>`, which is under the identical rule.
   */
  feedGuid?: string;
  feedId?: number;
  /**
   * The id the episode was LISTED under when it was saved — Podcast Index's, or
   * the RSS path's `-fnvHash(guid)`. Absent on records written before it
   * existed; `downloadEpisodeId` (lib/util.ts) decides what those play as, and
   * says why this is a money field rather than a React key.
   */
  episodeId?: number;
  title: string;
  feedTitle?: string;
  /**
   * The parent feed's `author`, the ARTIST: only for the search box of /downloads and the Library
   * pages. Nothing may key off it or pay it. Absent when the parent feed was not at hand, and
   * on records from before 2026-12-30.
   */
  feedAuthor?: string;
  image?: string;
  feedImage?: string;
  /**
   * The parent feed's `<podcast:medium>` when the download was saved, `''`
   * when that feed declared none. ABSENT means unknown — a record from before
   * the field, or one saved from a container that is not its parent — and
   * `deletesAfterPlay` (lib/util.ts) keeps an unknown file.
   */
  feedMedium?: string;
  duration?: number;
  datePublished?: number;

  // The document URLs, so an episode rebuilt from this record asks for the same
  // things the original did — which is what makes the cached copies below hit.
  chaptersUrl?: string;
  transcriptUrl?: string;
  transcriptType?: string;

  /**
   * The app's OWN request URLs whose responses were cached alongside the audio
   * — `/api/chapters?url=…`, `/api/transcript?url=…`.
   *
   * Stored as keys rather than as parsed content because that is what lets the
   * loaders stay ignorant of downloads: `useChapters` and `useTranscript` take a
   * URL, not an episode, so they can ask the cache for the exact request they
   * were about to make. Putting the parsed documents in this record instead
   * would mean handing both hooks an episode they have no other use for.
   */
  docKeys?: string[];

  // --- where the bytes are ------------------------------------------------------
  /**
   * `'parts'`: the bytes are Blobs in `BmbDownloadPartsDB` (`downloads-parts.ts`),
   * one per part, under {@link partsRun}. ABSENT: they are one entry in the
   * Cache API bucket `bmb-downloads-v1`, as every download was before parts —
   * and such a record reads that bucket for as long as it exists; nothing moves
   * its bytes (docs/downloads.md, "What a download costs in memory").
   */
  store?: 'parts';
  /** The run whose parts are this file. Another run of the same key is an orphan. */
  partsRun?: string;
  /**
   * The type the joined Blob is given, so the media element knows what it is
   * playing. With one Cache API entry this rode on the cached Response's
   * `content-type`; with parts it is kept here.
   */
  storedType?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('indexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'key' });
        /**
         * NO INDEXES, DELIBERATELY. The manager reads every record into memory
         * once (`hydrate`) and answers both lookups — by key and by item guid —
         * from Maps, because the by-guid one sits in front of `el.src = …` and
         * an IndexedDB round trip there would delay the start of every episode.
         *
         * An index would be a second mechanism answering a question already
         * answered. If the library ever grows past what is sensible to hold in
         * memory, add one here with a `DB_VERSION` bump — additively, never by
         * recreating the store.
         */
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A later version (a newer deploy in another tab) asks this one to close.
      // Holding on is what would block its upgrade, below — so this tab closes,
      // and its next read opens the new version.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'));
    // A second tab holding an older version open blocks the upgrade. Failing
    // loudly beats hanging forever behind a promise nothing settles.
    req.onblocked = () => reject(new Error('indexedDB upgrade blocked by another tab'));
  });
  // A failed open must not be memoised, or one transient failure disables
  // downloads for the life of the tab.
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function promisify<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexedDB request failed'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  const tx = db.transaction(STORE, mode);
  const result = promisify(fn(tx.objectStore(STORE)));
  if (mode === 'readonly') return result;
  // A WRITE is done when its transaction COMMITS, not when its request
  // succeeds: a full store aborts the transaction AFTER the request's success
  // (QuotaExceededError on `tx.error`). Resolving on the request let a record
  // that never reached disk read as saved — remembered in memory, gone after a
  // reload, its bytes orphaned in the cache.
  const committed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('indexedDB transaction aborted', 'AbortError'));
    tx.onerror = () => {}; // the abort that follows carries the error
  });
  const [value] = await Promise.all([result, committed]);
  return value;
}

export async function putRecord(record: DownloadRecord): Promise<void> {
  await withStore('readwrite', (s) => s.put(record));
}

export async function getRecord(key: string): Promise<DownloadRecord | null> {
  return (await withStore<DownloadRecord | undefined>('readonly', (s) => s.get(key))) ?? null;
}

export async function getAllRecords(): Promise<DownloadRecord[]> {
  return (await withStore<DownloadRecord[]>('readonly', (s) => s.getAll())) ?? [];
}

export async function deleteRecord(key: string): Promise<void> {
  await withStore('readwrite', (s) => s.delete(key));
}

export async function clearAllRecords(): Promise<void> {
  await withStore('readwrite', (s) => s.clear());
}

/**
 * Rebuild a playable {@link Episode} from a record.
 *
 * `enclosureUrl` is the ORIGINAL network URL, not the blob URL: resolving the
 * local bytes is the player's job, and it has a fallback path for an evicted
 * download that only works if the network URL is still here.
 *
 * `id` is NOT a React key here. `/api/value-splits`, the streaming split cache
 * and every boostagram's `itemID` read it, so it is the id the episode was
 * listed under — see `downloadEpisodeId`. `feedId` is only a Podcast Index hint,
 * and it is read through `downloadFeedId`: a playlist track saved before
 * 2026-12-10 stored the PLAYLIST's id, which must not open as its show or name
 * the playlist in a boostagram's `feedID`.
 */
export function dbRowToEpisode(r: DownloadRecord): Episode {
  return {
    id: downloadEpisodeId(r),
    guid: r.itemGuid,
    title: r.title,
    enclosureUrl: r.mainFile?.url ?? r.enclosureUrl,
    enclosureType: r.mainFile ? r.mainFile.type : r.enclosureType,
    ...(r.mainFile ? {
      enclosureLength: r.mainFile.length,
      alternateEnclosures: [{ source: r.enclosureUrl, type: r.enclosureType, length: r.enclosureLength, default: true }],
    } : {}),
    duration: r.duration,
    datePublished: r.datePublished,
    image: r.image,
    feedId: downloadFeedId(r),
    feedTitle: r.feedTitle,
    feedImage: r.feedImage,
    podcastGuid: r.feedGuid,
    chaptersUrl: r.chaptersUrl,
    transcriptUrl: r.transcriptUrl,
    transcriptType: r.transcriptType,
  };
}

/**
 * The minimal {@link Podcast} that goes with it.
 *
 * No payee: a record is a copy from disk, so `<Player>` asks the feed on play.
 */
export function dbRowToPodcast(r: DownloadRecord): Podcast {
  return {
    // 0 when the item's own feed id is not known (`downloadFeedId`): SHOW then
    // opens the show by its guid (`<DownloadsPage>`'s `openShow`).
    id: downloadFeedId(r),
    podcastGuid: r.feedGuid,
    title: r.feedTitle ?? r.title,
    image: r.feedImage,
    artwork: r.feedImage,
  };
}

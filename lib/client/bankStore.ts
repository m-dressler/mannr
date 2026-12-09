/**
 * The viewer's copy of the bank on this device: kept in `localStorage`
 * under {@link BANK_STORE_KEY}, bound to the viewer hint cookie, and brought
 * up to date through `/bank/api/sync`. Pages {@link subscribe} to render
 * from it: at once from the stored copy, then again after every change.
 *
 * Importing it syncs, and syncs again whenever the page may have missed a
 * change: coming back into view (unless synced within
 * {@link RESYNC_AFTER_MS}), restored from the back/forward cache, or back
 * online. Pages {@link update} it with their own writes' answers, then call
 * {@link sync}.
 *
 * A page belongs to the viewer it was loaded for. Before anything else it
 * does, it checks the viewer hint still names them: another tab may have
 * logged out, or in as someone else (see `checkViewer`).
 *
 * @module
 */
import {
  BANK_STORE_KEY,
  type BankStore,
  checkViewer,
  decideStore,
  isDrifted,
  mergeSync,
  parseStore,
  RESYNC_AFTER_MS,
  RETIRED_STORE_KEYS,
} from "@lib/common/bankStore.ts";
import { readViewerKey, viewerUserId } from "@lib/common/viewerCookie.ts";
import type { SyncPayload } from "@lib/server/sync/payload.ts";

/** Something re-rendering from the copy */
type Listener = (store: BankStore) => void;

const listeners = new Set<Listener>();

/** Drops the stored copy and leaves for `page`, as the viewer can't use it */
const leaveFor = (page: string) => {
  localStorage.removeItem(BANK_STORE_KEY);
  location.assign(page);
};

/**
 * The viewer hint this page was loaded under: whose page it is. Pressing
 * Back after logging out restores a page from the back/forward cache
 * without running scripts, still showing the previous viewer's data, so
 * the hint is checked again whenever the page acts.
 */
const pageViewerKey = readViewerKey(document.cookie);

/**
 * The viewer's stored copy, if any. Without a viewer hint the session is
 * gone: it heads for the login page.
 */
const load = (): BankStore | null => {
  RETIRED_STORE_KEYS.forEach((key) => localStorage.removeItem(key));
  const decision = decideStore(
    pageViewerKey,
    parseStore(localStorage.getItem(BANK_STORE_KEY)),
  );
  if (decision.action === "logged-out") {
    leaveFor("/bank/login");
    return null;
  }
  if (!decision.store) localStorage.removeItem(BANK_STORE_KEY);
  return decision.store;
};

let current = load();

/**
 * Whether the page still belongs to whoever the viewer hint names. If not,
 * it drops the copy, its and stored, and leaves: for the login page if
 * nobody is logged in, else it reloads as the new viewer.
 */
const isOwnPage = (): boolean => {
  if (pageViewerKey === null) return false; // `load` left already
  const { action } = checkViewer(pageViewerKey, readViewerKey(document.cookie));
  if (action === "keep") return true;
  current = null;
  if (action === "logged-out") leaveFor("/bank/login");
  else {
    localStorage.removeItem(BANK_STORE_KEY);
    location.reload();
  }
  return false;
};

/** Keeps `store` as the copy, here and stored, telling listeners if `changed` */
const keep = (store: BankStore, changed: boolean) => {
  current = store;
  try {
    localStorage.setItem(BANK_STORE_KEY, JSON.stringify(store));
  } catch (error) {
    // Full or blocked storage only costs the next page a full sync
    console.error("Couldn't store the bank", error);
  }
  if (changed) listeners.forEach((listener) => listener(store));
};

/** Settles once the page's async scripts (`/js/toast.ts`) have run */
const pageLoaded = new Promise<void>((resolve) => {
  if (document.readyState === "complete") resolve();
  else addEventListener("load", () => resolve(), { once: true });
});

/** Shows what happened to the viewer while answering a sync */
const announce = async ({ events }: SyncPayload) => {
  if (events.length === 0) return;
  await pageLoaded;
  for (const event of events) {
    dispatchEvent(new CustomEvent("toast", { detail: event.type }));
  }
};

/**
 * Fetches what changed since the copy's cursor (everything if `whole` or
 * without a copy) and merges it in. A merged copy whose row counts differ
 * from the server's is fetched whole once more.
 */
const fetchSync = async (whole: boolean): Promise<void> => {
  const viewerKey = pageViewerKey;
  if (viewerKey === null || !isOwnPage()) return;
  const base = whole ? null : current;

  const url = new URL("/bank/api/sync", location.origin);
  if (base) url.searchParams.set("since", base.cursor);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  // Answered for whoever the cookies named when it was sent
  if (!isOwnPage()) return;

  if (response.status === 304 && base) {
    return keep({ ...base, syncedAt: Date.now() }, false);
  }
  if (response.status === 401) return leaveFor("/bank/login");
  if (response.status === 403) return leaveFor("/bank/banned/");
  if (!response.ok) throw new Error(`Sync failed: ${response.status}`);

  const payload = await response.json<SyncPayload>();
  // The session changed hands mid-fetch: its answer is someone else's
  if (!isOwnPage() || payload.viewer.userId !== viewerUserId(viewerKey)) {
    return;
  }
  announce(payload);

  const merged = mergeSync(base, payload, viewerKey, Date.now());
  if (!payload.full && isDrifted(merged, payload.counts)) {
    return fetchSync(true);
  }
  keep(merged, true);
};

/** The sync running now, if any */
let running: Promise<void> | null = null;
/** The sync queued to run after it, if any */
let queued: Promise<void> | null = null;

/**
 * Brings the copy up to date. A call while a sync runs queues one more
 * after it (one at most), so a change made meanwhile is never missed.
 */
export const sync = (): Promise<void> => {
  if (!isOwnPage()) return Promise.resolve();
  if (running) {
    queued ??= running.then(() => {
      queued = null;
      return sync();
    });
    return queued;
  }
  running = fetchSync(false)
    .catch((error) => console.error("Couldn't sync the bank", error))
    .finally(() => running = null);
  return running;
};

/**
 * Calls `listener` with the copy now, if there is one, and again whenever
 * a sync changes it
 */
export const subscribe = (listener: Listener): void => {
  listeners.add(listener);
  if (current) listener(current);
};

/**
 * Applies `transform` to the copy and re-renders at once: for a write's
 * own answer, ahead of the sync that confirms it
 */
export const update = (transform: (store: BankStore) => BankStore): void => {
  if (current && isOwnPage()) keep(transform(current), true);
};

addEventListener("pageshow", (event) => {
  if (event.persisted) sync();
});
document.addEventListener("visibilitychange", () => {
  if (
    document.visibilityState === "visible" && isOwnPage() &&
    (!current || Date.now() - current.syncedAt >= RESYNC_AFTER_MS)
  ) sync();
});
addEventListener("online", () => sync());
// Another tab stored its viewer's copy, or dropped it on logging out
addEventListener("storage", (event) => {
  if (event.key === BANK_STORE_KEY || event.key === null) isOwnPage();
});

if (pageViewerKey !== null) sync();

/**
 * The viewer's copy of the bank on this device: kept in `localStorage`
 * under {@link BANK_STORE_KEY}, bound to the viewer hint cookie, and brought
 * up to date through `/bank/api/sync`. Pages {@link subscribe} to render
 * from it: at once from the stored copy, then again after every change.
 *
 * Importing it syncs, and syncs again whenever the page may have missed a
 * change: coming back into view (unless synced within
 * {@link RESYNC_AFTER_MS}), restored from the back/forward cache, back
 * online, or rung by a push (the service worker's `SYNC_MESSAGE`, however
 * recently it synced). Pages {@link update} it with their own writes'
 * answers, then call {@link sync}.
 *
 * A page belongs to the viewer it was loaded for. Before anything else it
 * does, it checks the viewer hint still names them: another tab may have
 * logged out, or in as someone else (see `checkViewer`). A page loaded
 * without the hint first probes whether its session is live, which sets
 * the hint if so (see `decideProbe`).
 *
 * Every sync's request reports whether it reached the server, as a
 * `CONNECTIVITY_EVENT` (`lib/client/offline.ts` shows the page offline by
 * it). A request unanswered within `SYNC_TIMEOUT_MS` counts as out of
 * reach, and while the server is, a visible page retries, backing off (see
 * `retryDelay`). Importing the store also keeps the app's service worker
 * installed and current (`lib/client/serviceWorker.ts`), which serves the
 * pages offline.
 *
 * @module
 */
import "./serviceWorker.ts";
import {
  BANK_STORE_KEY,
  type BankStore,
  checkViewer,
  decideProbe,
  decideStore,
  isDrifted,
  mergeSync,
  parseStore,
  RESYNC_AFTER_MS,
  RETIRED_STORE_KEYS,
  retryDelay,
  SYNC_TIMEOUT_MS,
} from "@lib/common/bankStore.ts";
import { readViewerKey, viewerUserId } from "@lib/common/viewerCookie.ts";
import {
  CONNECTIVITY_EVENT,
  type ConnectivityDetail,
  type ServerReach,
} from "@lib/common/offline.ts";
import { isSyncMessage } from "@lib/common/push.ts";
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
 * The viewer hint this page was loaded under: whose page it is, `null`
 * until a probe tells if it was loaded without one. Pressing Back after
 * logging out restores a page from the back/forward cache without running
 * scripts, still showing the previous viewer's data, so the hint is
 * checked again whenever the page acts.
 */
let pageViewerKey = readViewerKey(document.cookie);

/**
 * The viewer's stored copy, if any; none until a probe tells who the
 * viewer is if the page has no viewer hint.
 */
const load = (): BankStore | null => {
  RETIRED_STORE_KEYS.forEach((key) => localStorage.removeItem(key));
  const decision = decideStore(
    pageViewerKey,
    parseStore(localStorage.getItem(BANK_STORE_KEY)),
  );
  if (decision.action === "probe") return null;
  if (!decision.store) localStorage.removeItem(BANK_STORE_KEY);
  return decision.store;
};

let current = load();

/**
 * Whether the page still belongs to whoever the viewer hint names. If not,
 * it drops the copy, its and stored, and leaves: for the login page if
 * nobody is logged in, else it reloads as the new viewer. A page without a
 * viewer yet belongs to nobody.
 */
const isOwnPage = (): boolean => {
  if (pageViewerKey === null) return false; // Yet to probe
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

/** How many syncs in a row couldn't reach the server */
let unreachableSyncs = 0;
/** The retry of a sync that couldn't reach the server, if one is due */
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Retries syncing once {@link retryDelay} has passed, unless a retry is due
 * already or the page is hidden: coming back into view syncs then
 */
const scheduleRetry = () => {
  if (retryTimer !== null || document.visibilityState !== "visible") return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (document.visibilityState === "visible") sync();
  }, retryDelay(unreachableSyncs));
};

/** Reports how a sync's request fared, and retries if it found no server */
const reportReach = (reach: ServerReach) => {
  const detail: ConnectivityDetail = {
    reach,
    syncedAt: current?.syncedAt ?? null,
  };
  dispatchEvent(new CustomEvent(CONNECTIVITY_EVENT, { detail }));

  if (reach === "unreachable") {
    unreachableSyncs++;
    scheduleRetry();
    return;
  }
  unreachableSyncs = 0;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;
};

/**
 * A sync's answer: its status, and its payload if it was a success (`null`
 * for `304 Not Modified` and errors, which carry none)
 */
type SyncAnswer = { status: number; payload: SyncPayload | null };

/**
 * Asks for what changed since `cursor`, or for everything without one,
 * reading the whole answer, and reports whether the server could be
 * reached. An answer not read in full within {@link SYNC_TIMEOUT_MS} is
 * given up on, its body included: one that stalls midway counts as out of
 * reach like one that never starts, rather than holding up every later
 * sync behind it.
 */
const requestSync = async (cursor: string | null): Promise<SyncAnswer> => {
  const url = new URL("/bank/api/sync", location.origin);
  if (cursor !== null) url.searchParams.set("since", cursor);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const payload = response.ok ? await response.json<SyncPayload>() : null;
    reportReach("answered");
    return { status: response.status, payload };
  } catch (error) {
    reportReach("unreachable");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
};

/**
 * Merges `payload`, answered for `viewerKey` past the copy `base`, into a
 * copy and keeps it, telling listeners, unless the session changed hands
 * meanwhile. A merged copy whose row counts differ from the server's is
 * fetched whole once more. Yields whether a copy was kept.
 */
const keepAnswer = (
  base: BankStore | null,
  payload: SyncPayload,
  viewerKey: string,
): Promise<boolean> | boolean => {
  // The session changed hands mid-fetch: its answer is someone else's
  if (!isOwnPage() || payload.viewer.userId !== viewerUserId(viewerKey)) {
    return false;
  }
  announce(payload);

  const merged = mergeSync(base, payload, viewerKey, Date.now());
  if (!payload.full && isDrifted(merged, payload.counts)) {
    return fetchSync(true);
  }
  keep(merged, true);
  return true;
};

/**
 * Fetches what changed since the copy's cursor (everything if `whole` or
 * without a copy) and merges it in. Yields whether the copy is now current.
 */
const fetchSync = async (whole: boolean): Promise<boolean> => {
  const viewerKey = pageViewerKey;
  if (viewerKey === null || !isOwnPage()) return false;
  const base = whole ? null : current;

  const { status, payload } = await requestSync(base?.cursor ?? null);
  // Answered for whoever the cookies named when it was sent
  if (!isOwnPage()) return false;

  if (status === 304 && base) {
    keep({ ...base, syncedAt: Date.now() }, false);
    return true;
  }
  if (status === 401) {
    leaveFor("/bank/login");
    return false;
  }
  if (status === 403) {
    leaveFor("/bank/banned/");
    return false;
  }
  if (payload === null) throw new Error(`Sync failed: ${status}`);

  return keepAnswer(base, payload, viewerKey);
};

/**
 * For a page without a viewer: asks for everything without the hint, to
 * learn whether the session is live (its answer sets the hint) and act on
 * it (see `decideProbe`). An adopted viewer's answer is kept as their first
 * full sync. Yields whether the copy is now current.
 */
const probe = async (): Promise<boolean> => {
  const answer = await requestSync(null).catch(() => null);
  const decision = decideProbe(
    answer?.status ?? null,
    readViewerKey(document.cookie),
  );
  switch (decision.action) {
    case "logged-out":
      leaveFor("/bank/login");
      return false;
    case "banned":
      leaveFor("/bank/banned/");
      return false;
    case "retry":
      return false;
    case "adopt":
      // Only a success is adopted, so it carries a payload
      if (answer?.payload == null) return false;
      pageViewerKey = decision.viewerKey;
      current = load();
      return keepAnswer(null, answer.payload, decision.viewerKey);
  }
};

/** Settles {@link firstSync} */
let markSynced = () => {};

/**
 * Settles once a sync since the page loaded has succeeded: from then on,
 * a row missing from the copy is missing from the bank, not just not
 * synced yet. Pending for as long as every sync fails (e.g. offline).
 */
export const firstSync: Promise<void> = new Promise((resolve) => {
  markSynced = resolve;
});

/** The sync running now, if any */
let running: Promise<boolean> | null = null;
/** The sync queued to run after it, if any */
let queued: Promise<boolean> | null = null;

/**
 * Brings the copy up to date, probing first if the page has no viewer yet.
 * A call while a sync runs queues one more after it (one at most), so a
 * change made meanwhile is never missed. Yields whether the copy is now
 * current.
 */
export const sync = (): Promise<boolean> => {
  if (pageViewerKey !== null && !isOwnPage()) return Promise.resolve(false);
  if (running) {
    queued ??= running.then(() => {
      queued = null;
      return sync();
    });
    return queued;
  }
  running = (pageViewerKey === null ? probe() : fetchSync(false))
    .then((synced) => {
      if (synced) markSynced();
      return synced;
    })
    .catch((error) => {
      console.error("Couldn't sync the bank", error);
      return false;
    })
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
  if (document.visibilityState !== "visible") return;
  // A page yet to learn its viewer probes again, one that couldn't reach
  // the server retries
  if (
    pageViewerKey === null ||
    (isOwnPage() &&
      (!current || unreachableSyncs > 0 ||
        Date.now() - current.syncedAt >= RESYNC_AFTER_MS))
  ) sync();
});
addEventListener("online", () => sync());
/**
 * A push arrived: something changed, however recently the page synced.
 * Doorbells bypass the visibility throttle and the retry backoff and sync
 * hidden tabs too, bounded by `sync`'s single queued follow-up (accepted).
 */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (isSyncMessage(event.data)) sync();
  });
}
// Another tab stored its viewer's copy, or dropped it on logging out
addEventListener("storage", (event) => {
  if (event.key === BANK_STORE_KEY || event.key === null) isOwnPage();
});

sync();

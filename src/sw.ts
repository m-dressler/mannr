/**
 * The service worker of the installed app, registered with the scope of the
 * manifest (`/bank`) on every bank page (`lib/client/serviceWorker.ts`).
 *
 * It makes the bank open instantly and work offline, read-only: on install
 * it precaches the build's page shells and the assets they reference (the
 * {@link PrecacheManifest} the build writes ahead of this code, see
 * `lib/build/precache.ts`), then answers navigations with a shell and those
 * assets from that cache. Nothing else is touched: the API, logging in and
 * out, other origins and every non-GET go to the network as without it, and
 * the viewer's data lives in the store, never here.
 *
 * A deploy changes the manifest, so the browser installs the new worker when
 * a page checks for one. It precaches the new build in a cache of its own,
 * all or nothing, takes over at once, deletes the old build's cache, and the
 * pages it took over reload onto it.
 *
 * It also shows push notifications and opens their page when tapped, and
 * on each push rings the doorbell of every open bank page so it syncs at
 * once (see `showAndRing`); it keeps none of the bank's data itself.
 *
 * @module
 */
import { isQuiet, parsePushMessage, showAndRing } from "@lib/common/push.ts";
import {
  cacheNameFor,
  isStaleCache,
  PRECACHE_GLOBAL,
  precacheBuild,
  precachedUrlFor,
  type PrecacheManifest,
} from "@lib/common/precache.ts";

/**
 * The slivers of the service worker globals used here. The project compiles
 * against the DOM library, whose `self` is a `Window`, and adding the
 * WebWorker library alongside it conflicts, so they're declared locally.
 */
type ExtendableEvent = Event & { waitUntil(promise: Promise<unknown>): void };
type FetchEvent = ExtendableEvent & {
  request: Request;
  respondWith(response: Promise<Response>): void;
};
/**
 * `notification` is the notification a Declarative Web Push message proposes,
 * which the browser shows unless the worker shows another (iOS 18.4+); absent
 * or `null` where browsers propose none
 */
type PushEvent = ExtendableEvent & {
  data: { json(): unknown } | null;
  notification?: Notification | null;
};
type NotificationEvent = ExtendableEvent & { notification: Notification };
type WindowClient = {
  url: string;
  postMessage(message: unknown): void;
  focus(): Promise<WindowClient>;
  navigate(url: string): Promise<WindowClient | null>;
};
type ServiceWorkerScope = {
  registration: ServiceWorkerRegistration;
  location: { origin: string };
  clients: {
    matchAll(
      options: { type: "window"; includeUncontrolled?: boolean },
    ): Promise<WindowClient[]>;
    openWindow(url: string): Promise<WindowClient | null>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(
    type: "install",
    listener: (e: ExtendableEvent) => void,
  ): void;
  addEventListener(
    type: "activate",
    listener: (e: ExtendableEvent) => void,
  ): void;
  addEventListener(type: "fetch", listener: (e: FetchEvent) => void): void;
  addEventListener(type: "push", listener: (e: PushEvent) => void): void;
  addEventListener(
    type: "notificationclick",
    listener: (e: NotificationEvent) => void,
  ): void;
};
declare const self:
  & ServiceWorkerScope
  & Record<typeof PRECACHE_GLOBAL, PrecacheManifest>;

/** This build's precached files, written ahead of this code by the build */
const MANIFEST = self[PRECACHE_GLOBAL];
/** The cache holding this build's precached files */
const CACHE = cacheNameFor(MANIFEST.buildId);

/**
 * Precaches this build past the HTTP cache (a shell's URL never changes),
 * whole or not at all (see `precacheBuild`)
 */
const precache = () =>
  precacheBuild(
    { caches, fetch: (url) => fetch(url, { cache: "reload" }) },
    CACHE,
    [...MANIFEST.shells, ...MANIFEST.assets],
  );

// A new build takes over at once: its pages reload onto it
// (`lib/client/serviceWorker.ts`), and the old build's cache goes
self.addEventListener(
  "install",
  (event) => event.waitUntil(precache().then(() => self.skipWaiting())),
);
self.addEventListener("activate", (event) =>
  event.waitUntil((async () => {
    const stale = (await caches.keys()).filter((name) =>
      isStaleCache(name, MANIFEST.buildId)
    );
    await Promise.all(stale.map((name) => caches.delete(name)));
    await self.clients.claim();
  })()));

self.addEventListener("fetch", (event) => {
  const url = precachedUrlFor(event.request, self.location.origin, MANIFEST);
  if (url === null) return; // The network's, as without a worker

  // Missing from the cache (evicted, say), the network still has it
  event.respondWith(
    caches.open(CACHE)
      .then((cache) => cache.match(url))
      .then((cached) => cached ?? fetch(event.request)),
  );
});

/** The push's JSON, or `null` if it has none or it isn't JSON */
const readJson = (event: PushEvent): unknown => {
  try {
    return event.data?.json() ?? null;
  } catch {
    return null;
  }
};

/**
 * The cache keeping, per tag, when a notification under it last alerted
 * this device (see `quietWithin` in `PushNotification`). Not a build's, so
 * a new worker keeps it: one tiny entry per tag that asked to stay quiet.
 */
const QUIET_CACHE = "mannr-quiet";

/** The key under which {@link QUIET_CACHE} keeps `tag`'s last alert */
const quietKey = (tag: string) =>
  new URL(`/__quiet/${encodeURIComponent(tag)}`, self.location.origin).href;

/** When a notification under `tag` last alerted, in epoch ms; `null` if never or unknown */
const lastAlertAt = async (tag: string): Promise<number | null> => {
  try {
    const kept = await (await caches.open(QUIET_CACHE)).match(quietKey(tag));
    return kept ? Number(await kept.text()) : null;
  } catch {
    return null;
  }
};

/** Keeps that a notification under `tag` alerted at `now` (epoch ms) */
const recordAlert = async (tag: string, now: number): Promise<void> => {
  try {
    await (await caches.open(QUIET_CACHE)).put(
      quietKey(tag),
      new Response(String(now)),
    );
  } catch (error) {
    console.warn("Couldn't keep when a notification alerted", error);
  }
};

self.addEventListener("push", (event) => {
  const notification = parsePushMessage(readJson(event));
  if (!notification) return console.warn("Ignoring malformed push", event);
  const { tag, quietWithin } = notification;

  event.waitUntil((async () => {
    const now = Date.now();
    const quiet = tag !== undefined &&
      isQuiet({ quietWithin, lastAlertAt: await lastAlertAt(tag), now });
    if (tag !== undefined && quietWithin !== undefined && !quiet) {
      await recordAlert(tag, now);
    }
    await showAndRing({
      // Quiet, the worker shows a silent one in place of the browser's own
      browserShows: event.notification != null && !quiet,
      show: () =>
        self.registration.showNotification(notification.title, {
          body: notification.body,
          tag,
          silent: quiet,
          icon: "/logos/logo_192.png",
          data: { navigate: notification.navigate },
        }),
      // Only the pages this worker controls: the bank's
      windows: () =>
        self.clients.matchAll({ type: "window", includeUncontrolled: false }),
    });
  })());
});

/** The page a tapped notification opens; the bank if it names none */
const navigateTarget = (notification: Notification): string => {
  const data: unknown = notification.data;
  return typeof data === "object" && data !== null && "navigate" in data &&
      typeof data.navigate === "string"
    ? data.navigate
    : "/bank";
};

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = navigateTarget(event.notification);

  // Reuse an open window of the app rather than stacking new ones. Only
  // windows this worker controls (`/bank`, claimed on activation) can be
  // navigated; others, like the homepage, would end up beside a new one.
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window" });
    if (open) {
      const focused = await open.focus();
      if (await focused.navigate(url).catch(() => null)) return;
    }
    await self.clients.openWindow(url);
  })());
});

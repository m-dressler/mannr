/**
 * The service worker of the installed app, registered with the scope of the
 * manifest (`/bank`). It only shows push notifications and opens their page
 * when tapped: there is no `fetch` handler, so nothing is cached and every
 * page loads from the network as without it.
 *
 * @module
 */
import { parsePushMessage } from "@lib/common/push.ts";

/**
 * The slivers of the service worker globals used here. The project compiles
 * against the DOM library, whose `self` is a `Window`, and adding the
 * WebWorker library alongside it conflicts, so they're declared locally.
 */
type ExtendableEvent = Event & { waitUntil(promise: Promise<unknown>): void };
type PushEvent = ExtendableEvent & { data: { json(): unknown } | null };
type NotificationEvent = ExtendableEvent & { notification: Notification };
type WindowClient = {
  url: string;
  focus(): Promise<WindowClient>;
  navigate(url: string): Promise<WindowClient | null>;
};
type ServiceWorkerScope = {
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(
      options: { type: "window" },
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
  addEventListener(type: "push", listener: (e: PushEvent) => void): void;
  addEventListener(
    type: "notificationclick",
    listener: (e: NotificationEvent) => void,
  ): void;
};
declare const self: ServiceWorkerScope;

// A new version takes over right away; there's no cache whose shape could
// differ between versions
self.addEventListener(
  "install",
  (event) => event.waitUntil(self.skipWaiting()),
);
self.addEventListener(
  "activate",
  (event) => event.waitUntil(self.clients.claim()),
);

/** The push's JSON, or `null` if it has none or it isn't JSON */
const readJson = (event: PushEvent): unknown => {
  try {
    return event.data?.json() ?? null;
  } catch {
    return null;
  }
};

self.addEventListener("push", (event) => {
  const notification = parsePushMessage(readJson(event));
  if (!notification) return console.warn("Ignoring malformed push", event);

  event.waitUntil(
    self.registration.showNotification(notification.title, {
      body: notification.body,
      tag: notification.tag,
      icon: "/logos/logo_192.png",
      data: { navigate: notification.navigate },
    }),
  );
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

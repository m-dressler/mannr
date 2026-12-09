/**
 * The decisions behind the bank working offline, kept pure: whether the
 * page counts as offline (`lib/client/offline.ts` shows it and disables
 * writes), and whether it reloads onto a new service worker
 * (`lib/client/serviceWorker.ts`).
 *
 * @module
 */

/** Whether writes can reach the server, as far as the page can tell */
export type Connectivity = "online" | "offline";

/**
 * How a request to the server fared: `answered`, with any status, or
 * `unreachable` when no answer came
 */
export type ServerReach = "answered" | "unreachable";

/**
 * What the page learns about its connection: the browser's `offline` and
 * `online` events, and how a request to the server fared
 * ({@link ServerReach}).
 */
export type ConnectivityEvent =
  | "browser-offline"
  | "browser-online"
  | ServerReach;

/**
 * The window event the store dispatches after each sync's request
 * (`lib/client/bankStore.ts`), which `lib/client/offline.ts` shows the page
 * by. An event rather than an import, so a page can show it without the
 * store (the about page, open to anyone).
 */
export const CONNECTIVITY_EVENT = "bank:connectivity";

/**
 * A {@link CONNECTIVITY_EVENT}'s detail: how the request fared, and when the
 * viewer's copy was last synced (epoch ms, `null` without one)
 */
export type ConnectivityDetail = {
  reach: ServerReach;
  syncedAt: number | null;
};

/** A page's {@link Connectivity} on loading, by `navigator.onLine` */
export const initialConnectivity = (browserOnline: boolean): Connectivity =>
  browserOnline ? "online" : "offline";

/**
 * The {@link Connectivity} after `event`. The browser saying it is offline,
 * or a request finding the server out of reach, makes it offline; only the
 * server answering brings it back. The browser saying it is online again
 * changes nothing yet: it proves no route to the server (a captive portal,
 * say), and the store syncs on it, whose answer decides.
 */
export const nextConnectivity = (
  state: Connectivity,
  event: ConnectivityEvent,
): Connectivity => {
  switch (event) {
    case "browser-offline":
    case "unreachable":
      return "offline";
    case "answered":
      return "online";
    case "browser-online":
      return state;
  }
};

/**
 * A write control's state: whether it is `disabled`, and whether that is
 * the offline lock (`lockedOffline`) rather than its own handler's
 */
export type ControlLock = { disabled: boolean; lockedOffline: boolean };

/**
 * A write control's {@link ControlLock} once the page is, or stays,
 * `offline` or not. Offline, an enabled control is locked, including one
 * whose own handler just enabled it again (its `finally` after a request
 * spanning the drop): a control another lock holds is left to that lock.
 * Back online only the offline lock is lifted, so a control still busy
 * with its own write stays disabled until its handler is done.
 */
export const lockControl = (
  { offline, disabled, lockedOffline }: ControlLock & { offline: boolean },
): ControlLock => {
  if (offline) {
    return disabled
      ? { disabled, lockedOffline }
      : { disabled: true, lockedOffline: true };
  }
  return lockedOffline
    ? { disabled: false, lockedOffline: false }
    : { disabled, lockedOffline };
};

/**
 * How long after reloading onto a new service worker another new one is
 * left to the next load, in ms. Each deploy installs one worker, so a page
 * reloads once per deploy; workers replacing each other faster (a deploy
 * still spreading, its old and new `/sw.js` served by turns) would
 * otherwise reload the page in a loop.
 */
export const RELOAD_GUARD_MS = 10_000;

/**
 * What a page does when a new service worker takes control of it:
 *
 * - `stay` if no worker controlled it before (`hadController`): it is the
 *   page the first worker was installed from, current already;
 * - `wait` `ms` and decide again, if within {@link RELOAD_GUARD_MS} of its
 *   last such reload (`lastReloadAt`, epoch ms, `null` if none): workers
 *   replacing each other faster can't loop it, and a second deploy still
 *   lands once the guard is over;
 * - else `reload` onto the new build, as it runs the old build's code while
 *   the new worker serves the new build's files;
 * - but `later` if the viewer is `busy` with it (a dialog open, text typed,
 *   a write under way), which reloading would lose or cut off: then once
 *   the page is hidden, decided anew.
 */
export const decideWorkerReload = (
  { hadController, lastReloadAt, now, busy }: {
    hadController: boolean;
    lastReloadAt: number | null;
    now: number;
    busy: boolean;
  },
):
  | { action: "reload" | "later" | "stay" }
  | { action: "wait"; ms: number } => {
  if (!hadController) return { action: "stay" };
  if (lastReloadAt !== null && now - lastReloadAt < RELOAD_GUARD_MS) {
    return { action: "wait", ms: lastReloadAt + RELOAD_GUARD_MS - now };
  }
  return { action: busy ? "later" : "reload" };
};

/**
 * Field types whose text isn't worth keeping a page on an old build for:
 * scripts set the value of hidden fields, buttons and choices as they
 * render, and a search is quickly typed again
 */
const UNLOSABLE_FIELDS = new Set([
  "hidden",
  "checkbox",
  "radio",
  "submit",
  "button",
  "reset",
  "image",
  "search",
]);

/**
 * Whether a form field holds text the viewer typed and can see, which
 * reloading would lose: its value differs from the one it was loaded with,
 * and it is in an open `dialog`, or in none and `rendered`. Text left in a
 * closed dialog (after a failed send, say) is out of sight and out of mind;
 * so are searches (see {@link UNLOSABLE_FIELDS}).
 */
export const isLosableInput = (
  { type, value, defaultValue, dialog, rendered }: {
    type: string;
    value: string;
    defaultValue: string;
    dialog: "open" | "closed" | "none";
    rendered: boolean;
  },
): boolean =>
  !UNLOSABLE_FIELDS.has(type) && value !== defaultValue &&
  (dialog === "open" || (dialog === "none" && rendered));

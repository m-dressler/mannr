/**
 * Shows when the bank is offline, and keeps writes from being tried then.
 * Importing it is all a page does: it follows how the store's syncs fare
 * (its `CONNECTIVITY_EVENT`s) and the browser's `online` and `offline`
 * events (see `nextConnectivity` for what each means). It doesn't import the
 * store, so a page open to anyone (the about page) shows it too; such a
 * page calls {@link confirmReconnects}, as no sync tells it when the server
 * answers again.
 *
 * While offline:
 * - the layout's `#offline-badge` shows, saying how current the copy on
 *   screen is (its `data-as-of`, `[WHEN]` replaced by the time of the last
 *   sync, else its `data-label` alone);
 * - every `[data-needs-network]` control is disabled, those rendered later
 *   or enabled again by their own handler too, and enabled once back online
 *   unless their own handler still holds them (see `lockControl`);
 * - every `[data-offline-hint]` shows, saying why.
 *
 * @module
 */
import { SYNC_TIMEOUT_MS } from "@lib/common/bankStore.ts";
import { formatWhen } from "@lib/common/formatWhen.ts";
import {
  type Connectivity,
  CONNECTIVITY_EVENT,
  type ConnectivityDetail,
  type ConnectivityEvent,
  initialConnectivity,
  lockControl,
  nextConnectivity,
} from "@lib/common/offline.ts";
import DOMReadyPromise from "@md/dom-ready-promise";

/** Controls that write, which can't while offline */
const NEEDS_NETWORK = "[data-needs-network]";
/** Marks a control the offline lock disabled (see `lockControl`) */
const LOCKED_OFFLINE = "data-offline-locked";

let state: Connectivity = initialConnectivity(navigator.onLine);

/** When the viewer's copy was last synced, in epoch ms, as last reported */
let syncedAt: number | null = null;

/** Applies the offline lock, or lifts it, on `control` (see `lockControl`) */
const lock = (control: Element) => {
  if (!(control instanceof HTMLButtonElement)) return;
  const next = lockControl({
    offline: state === "offline",
    disabled: control.disabled,
    lockedOffline: control.hasAttribute(LOCKED_OFFLINE),
  });
  if (control.disabled !== next.disabled) control.disabled = next.disabled;
  control.toggleAttribute(LOCKED_OFFLINE, next.lockedOffline);
};

/** Locks, or unlocks, the write controls `root` is or holds */
const lockWithin = (root: Element | Document) => {
  if (root instanceof Element && root.matches(NEEDS_NETWORK)) lock(root);
  root.querySelectorAll(NEEDS_NETWORK).forEach(lock);
};

/**
 * While offline, locks write controls rendered meanwhile (a history's
 * buttons) and those their own handler enables again
 */
const observer = new MutationObserver((records) => {
  for (const { type, target, addedNodes } of records) {
    if (type === "attributes" && target instanceof Element) {
      if (target.matches(NEEDS_NETWORK)) lock(target);
      continue;
    }
    addedNodes.forEach((node) => {
      if (node instanceof Element) lockWithin(node);
    });
  }
});

/** The badge's text: offline, and since when the copy is, if known */
const badgeText = (badge: HTMLElement): string => {
  const { label = "", asOf } = badge.dataset;
  if (syncedAt === null || !asOf) return label;
  return asOf.replace("[WHEN]", formatWhen(new Date(syncedAt), new Date()));
};

/** Shows the page as {@link state} says */
const render = async () => {
  await DOMReadyPromise;
  const offline = state === "offline";

  const badge = document.getElementById("offline-badge");
  if (badge) {
    badge.hidden = !offline;
    if (offline) badge.textContent = badgeText(badge);
  }
  document.querySelectorAll<HTMLElement>("[data-offline-hint]")
    .forEach((hint) => hint.hidden = !offline);

  lockWithin(document);
  if (offline) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ["disabled"],
    });
  } else observer.disconnect();
};

/**
 * Takes `event` into account, re-rendering if it changes anything. While
 * offline every event re-renders, as the badge's time may have moved on.
 */
const noteConnectivity = (event: ConnectivityEvent) => {
  const next = nextConnectivity(state, event);
  const changed = next !== state;
  state = next;
  if (changed || next === "offline") render();
};

/**
 * For a page without the store, whose syncs would tell when the server
 * answers again: once the browser is back online, asks the server for the
 * page's own headers and goes by whether it answers. A `HEAD` request, as
 * the service worker answers only `GET`s, and past the HTTP cache.
 */
export const confirmReconnects = (): void => {
  addEventListener("online", () => {
    fetch(location.href, {
      method: "HEAD",
      cache: "no-store",
      signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
    }).then(
      () => noteConnectivity("answered"),
      () => noteConnectivity("unreachable"),
    );
  });
};

addEventListener(CONNECTIVITY_EVENT, (event) => {
  const detail = (event as CustomEvent<ConnectivityDetail>).detail;
  syncedAt = detail.syncedAt;
  noteConnectivity(detail.reach);
});
addEventListener("offline", () => noteConnectivity("browser-offline"));
addEventListener("online", () => noteConnectivity("browser-online"));
render();

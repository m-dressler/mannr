/**
 * Keeps the app's service worker (`src/sw.ts`) installed and current, and
 * the page on the build it serves. Every bank page imports it.
 *
 * Importing it registers the worker, and checks for a new one on every load
 * and whenever the page comes back into view (unless checked within
 * {@link UPDATE_CHECK_AFTER_MS}). There is no server to ask whether a
 * deploy happened: a new build changes `/sw.js`, which the browser compares
 * byte for byte. A new worker precaches its build and takes over at once;
 * the page then reloads onto it, once (see `decideWorkerReload`), so it
 * never runs one build's code beside another's files. A page the viewer is
 * busy with (a dialog open, text typed, a write under way, which pages mark
 * `aria-busy`) reloads only once hidden and idle, so nothing is lost.
 *
 * In development the same holds: a live reload first shows the shell the
 * worker cached, whose update check then finds the rebuilt `/sw.js` and
 * reloads once more onto it.
 *
 * @module
 */
import { decideWorkerReload, isLosableInput } from "@lib/common/offline.ts";
import { SERVICE_WORKER } from "@lib/common/precache.ts";

/** How long after an update check coming back into view skips one, in ms */
const UPDATE_CHECK_AFTER_MS = 60_000;

/**
 * `sessionStorage` key of when this tab last reloaded onto a new worker,
 * in epoch ms: it outlives the reload, which a variable doesn't
 */
const RELOADED_AT_KEY = "MANNR:sw-reloaded-at";

/**
 * The app's worker registration, registering it if it isn't yet. Push
 * subscribes through it, so it is the one registration of the app.
 */
export const registerServiceWorker = (): Promise<ServiceWorkerRegistration> =>
  navigator.serviceWorker.register(SERVICE_WORKER.url, {
    scope: SERVICE_WORKER.scope,
  });

/** When this tab last reloaded onto a new worker, if it did */
const lastReloadAt = (): number | null => {
  const stored = Number(sessionStorage.getItem(RELOADED_AT_KEY));
  return stored > 0 ? stored : null;
};

/** `field` as {@link isLosableInput} judges it */
const toLosable = (field: HTMLInputElement | HTMLTextAreaElement) => {
  const dialog = field.closest("dialog");
  return {
    type: field.type,
    value: field.value,
    defaultValue: field.defaultValue,
    dialog: dialog === null ? "none" : dialog.open ? "open" : "closed",
    rendered: field.getClientRects().length > 0,
  } as const;
};

/**
 * Whether the viewer is busy with the page: a dialog open, text typed into
 * a field they can see, or a write under way (marked `aria-busy`)
 */
const isBusy = (): boolean =>
  document.querySelector("dialog[open], [aria-busy=true]") !== null ||
  [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  )].some((field) => isLosableInput(toLosable(field)));

if ("serviceWorker" in navigator) {
  /** The worker controlling the page before the latest change, if any */
  let controller = navigator.serviceWorker.controller;
  /** Whether a reload onto a new worker waits for the page to be hidden */
  let reloadLater = false;

  /** The re-decision due once the reload guard is over, if any */
  let guardTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Reloads onto the new worker now, once hidden, after the reload guard,
   * or not (see `decideWorkerReload`)
   */
  const reloadOntoWorker = (hadController: boolean) => {
    const now = Date.now();
    const decision = decideWorkerReload({
      hadController,
      lastReloadAt: lastReloadAt(),
      now,
      busy: isBusy(),
    });
    reloadLater = decision.action === "later";
    if (guardTimer !== null) clearTimeout(guardTimer);
    guardTimer = decision.action === "wait"
      ? setTimeout(() => {
        guardTimer = null;
        reloadOntoWorker(true);
      }, decision.ms)
      : null;
    if (decision.action !== "reload") return;
    sessionStorage.setItem(RELOADED_AT_KEY, String(now));
    location.reload();
  };

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    const hadController = controller !== null;
    controller = navigator.serviceWorker.controller;
    reloadOntoWorker(hadController);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && reloadLater) {
      reloadOntoWorker(true);
    }
  });

  /** When the last update check ran, in epoch ms */
  let checkedAt = 0;

  /**
   * Registers the worker, or asks the browser to look for a new one if it
   * has one already: registering a worker it has doesn't check
   */
  const checkForUpdate = async () => {
    checkedAt = Date.now();
    try {
      const registration = await registerServiceWorker();
      // A first install is fetching the worker right now
      if (registration.active) await registration.update();
    } catch (error) {
      // Offline, an update check fails; the installed worker serves on
      console.warn("Couldn't check for a new service worker", error);
    }
  };

  checkForUpdate();
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      Date.now() - checkedAt >= UPDATE_CHECK_AFTER_MS
    ) checkForUpdate();
  });
}

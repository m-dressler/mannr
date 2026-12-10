/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import {
  type Connectivity,
  type ConnectivityEvent,
  decideWorkerReload,
  initialConnectivity,
  isLosableInput,
  lockControl,
  nextConnectivity,
  RELOAD_GUARD_MS,
} from "./offline.ts";

Deno.test("initialConnectivity: the browser's word until a sync tells", () => {
  assertEquals(initialConnectivity(true), "online");
  assertEquals(initialConnectivity(false), "offline");
});

Deno.test("nextConnectivity: the browser going offline, or the server out of reach, is offline", () => {
  for (const state of ["online", "offline"] as const) {
    assertEquals(nextConnectivity(state, "browser-offline"), "offline");
    assertEquals(nextConnectivity(state, "unreachable"), "offline");
  }
});

Deno.test("nextConnectivity: only the server answering is back online", () => {
  assertEquals(nextConnectivity("offline", "answered"), "online");
  // The browser's word alone doesn't do: the sync it triggers must answer
  assertEquals(nextConnectivity("offline", "browser-online"), "offline");
  assertEquals(nextConnectivity("online", "browser-online"), "online");
});

Deno.test("nextConnectivity: a sequence going down and coming back", () => {
  const events: ConnectivityEvent[] = [
    "answered",
    "browser-offline",
    "unreachable",
    "browser-online",
    "answered",
  ];
  const states: Connectivity[] = [];
  events.reduce((state, event) => {
    const next = nextConnectivity(state, event);
    states.push(next);
    return next;
  }, initialConnectivity(true));

  assertEquals(states, ["online", "offline", "offline", "offline", "online"]);
});

const NOW = Date.UTC(2026, 11, 9, 12);
/** A page a worker controlled, never reloaded onto one, idle */
const IDLE = { hadController: true, lastReloadAt: null, now: NOW, busy: false };

Deno.test("decideWorkerReload: an idle page a worker controlled reloads onto the new one", () => {
  assertEquals(decideWorkerReload(IDLE), { action: "reload" });
});

Deno.test("decideWorkerReload: a page no worker controlled yet stays, current already", () => {
  // The first install claims the page it was registered from
  assertEquals(decideWorkerReload({ ...IDLE, hadController: false }), {
    action: "stay",
  });
});

Deno.test("decideWorkerReload: a busy page reloads later, keeping what the viewer is doing", () => {
  assertEquals(decideWorkerReload({ ...IDLE, busy: true }), {
    action: "later",
  });
});

Deno.test("decideWorkerReload: within the guard period it decides again once that is over", () => {
  // Flip-flopping workers can't loop, and a second deploy still lands
  assertEquals(
    decideWorkerReload({ ...IDLE, lastReloadAt: NOW - RELOAD_GUARD_MS + 1 }),
    { action: "wait", ms: 1 },
  );
  assertEquals(
    decideWorkerReload({ ...IDLE, busy: true, lastReloadAt: NOW - 1_000 }),
    { action: "wait", ms: RELOAD_GUARD_MS - 1_000 },
  );
  assertEquals(
    decideWorkerReload({ ...IDLE, lastReloadAt: NOW - RELOAD_GUARD_MS }),
    { action: "reload" },
  );
});

/** A field the viewer can see, outside any dialog, holding `value` */
const field = (type: string, value: string, defaultValue = "") => ({
  type,
  value,
  defaultValue,
  dialog: "none" as const,
  rendered: true,
});

Deno.test("isLosableInput: text the viewer typed and can see counts", () => {
  assertEquals(isLosableInput(field("text", "Thanks for the help")), true);
  assertEquals(isLosableInput(field("number", "25")), true);
  assertEquals(isLosableInput(field("textarea", "hi")), true);
  assertEquals(isLosableInput(field("email", "a@b.c", "a@b.c")), false);
  assertEquals(isLosableInput(field("text", "")), false);
});

Deno.test("isLosableInput: search text, script-set and choice fields don't count", () => {
  assertEquals(isLosableInput(field("search", "sam")), false);
  // A hidden field's value is its default; choices are set by scripts too
  assertEquals(isLosableInput(field("hidden", "key")), false);
  assertEquals(isLosableInput(field("checkbox", "on")), false);
  assertEquals(isLosableInput(field("radio", "id:1")), false);
});

Deno.test("isLosableInput: only text in an open dialog, or shown outside any, counts", () => {
  const typed = field("text", "Thanks for the help");
  assertEquals(isLosableInput({ ...typed, dialog: "open" }), true);
  // Left behind in a dialog closed after a failed send
  assertEquals(isLosableInput({ ...typed, dialog: "closed" }), false);
  assertEquals(isLosableInput({ ...typed, rendered: false }), false);
  // A field an open dialog shows counts whatever the page behind it does
  assertEquals(
    isLosableInput({ ...typed, dialog: "open", rendered: false }),
    true,
  );
});

Deno.test("lockControl: offline, an enabled write control is disabled, and the lock is the offline one", () => {
  assertEquals(
    lockControl({ offline: true, disabled: false, lockedOffline: false }),
    { disabled: true, lockedOffline: true },
  );
});

Deno.test("lockControl: offline, a control its own handler disabled is left to it", () => {
  assertEquals(
    lockControl({ offline: true, disabled: true, lockedOffline: false }),
    { disabled: true, lockedOffline: false },
  );
});

Deno.test("lockControl: offline, a handler enabling its control again doesn't free it", () => {
  // e.g. a push toggle's `finally`, run after the page went offline
  const ownLock = lockControl({
    offline: true,
    disabled: true,
    lockedOffline: false,
  });
  const enabledByHandler = { ...ownLock, disabled: false };
  assertEquals(
    lockControl({ offline: true, ...enabledByHandler }),
    { disabled: true, lockedOffline: true },
  );
});

Deno.test("lockControl: back online, only the offline lock is lifted", () => {
  assertEquals(
    lockControl({ offline: false, disabled: true, lockedOffline: true }),
    { disabled: false, lockedOffline: false },
  );
  // Still busy with its own write
  assertEquals(
    lockControl({ offline: false, disabled: true, lockedOffline: false }),
    { disabled: true, lockedOffline: false },
  );
  assertEquals(
    lockControl({ offline: false, disabled: false, lockedOffline: false }),
    { disabled: false, lockedOffline: false },
  );
});

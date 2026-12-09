/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
/**
 * Tests of the client store against stand-ins for the browser: a document
 * whose cookie a test changes as another tab would, `localStorage`,
 * `location` and `fetch`. Each test imports a fresh copy of the module, as
 * each page load does.
 *
 * @module
 */
import {
  applyTransactionChange,
  BANK_STORE_KEY,
  type BankStore,
} from "@lib/common/bankStore.ts";
import type { SyncPayload } from "@lib/server/sync/payload.ts";
import type { UserInfo } from "@lib/server/viewer.ts";
import { assertEquals } from "@std/assert";

/** The viewer hints of two users, X and Y */
const X = "1.0";
const Y = "2.0";

const viewerOf = (viewerKey: string): UserInfo => {
  const userId = Number(viewerKey.split(".")[0]);
  return {
    userId,
    email: `user${userId}@example.com`,
    roles: 0,
    gravatarId: `g${userId}`,
    first_name: `User${userId}`,
    last_name: "",
    mps: 10,
    reserved_mps: 0,
    created_at: 0,
    referrer: null,
    referrer_name: null,
    invited_count: 0,
    streak_days: 1,
    streak_at: null,
  };
};

/** A pending mint to user 3, which X may vouch for */
const PENDING = {
  id: 7,
  recipient_user_id: 3,
  sender_user_id: null,
  created_by_user_id: 4,
  delta: 10,
  reason: "Gym",
  transaction_type: "mint",
  status: "pending",
  required_vouches: 2,
  vouch_count: 1,
  created_at: 0,
  revoked_by_user_id: null,
  revoked_at: null,
  revoke_reason: null,
} as const;

/** `viewerKey`'s copy of the bank, synced just now */
const storeOf = (viewerKey: string): BankStore => ({
  viewerKey,
  cursor: `1.${viewerKey}.5`,
  syncedAt: Date.now(),
  viewer: viewerOf(viewerKey),
  users: {},
  transactions: { [PENDING.id]: PENDING },
  vouched: [],
});

/** A full sync answer for `viewerKey` holding nothing */
const fullSync = (viewerKey: string): SyncPayload => ({
  cursor: `1.${viewerKey}.7`,
  full: true,
  viewer: viewerOf(viewerKey),
  users: [],
  transactions: [],
  vouched: [],
  counts: { users: 0, transactions: 0, vouched: 0 },
  events: [],
});

/** A `localStorage` over a `Map` */
const fakeStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
};

/** The globals the browser stand-ins replace, to put back after a test */
const REPLACED = [
  "document",
  "localStorage",
  "location",
  "fetch",
  "addEventListener",
  "dispatchEvent",
] as const;

/**
 * Puts stand-ins for the browser in place, with the viewer hint `cookie`
 * and `stored` in `localStorage`. `respond` answers each fetch; by default
 * nothing changed. Disposing it puts the real globals back.
 */
const browser = (
  { cookie, stored, respond = () => new Response(null, { status: 304 }) }: {
    cookie: string | null;
    stored: BankStore | null;
    respond?: () => Response;
  },
) => {
  const originals = REPLACED.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  const storage = fakeStorage();
  if (stored) storage.setItem(BANK_STORE_KEY, JSON.stringify(stored));
  const document = Object.assign(new EventTarget(), {
    cookie: cookie === null ? "" : `bank_viewer=${cookie}`,
    readyState: "complete",
    visibilityState: "visible",
  });
  const navigations: string[] = [];
  const fetched: string[] = [];
  const page = new EventTarget();
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  define("document", document);
  define("localStorage", storage);
  define("location", {
    origin: "https://mannr.org",
    assign: (url: string) => navigations.push(`assign:${url}`),
    reload: () => navigations.push("reload"),
  });
  define("fetch", (input: string | URL) => {
    const url = new URL(input);
    fetched.push(url.pathname + url.search);
    // A `respond` that throws rejects, as a fetch failing to arrive does
    return (async () => respond())();
  });
  define("addEventListener", page.addEventListener.bind(page));
  define("dispatchEvent", page.dispatchEvent.bind(page));
  return {
    storage,
    navigations,
    fetched,
    /** Logs in as `viewerKey`, or out if `null`, as another tab would */
    setViewer: (viewerKey: string | null) => {
      document.cookie = viewerKey === null ? "" : `bank_viewer=${viewerKey}`;
    },
    /** Fires `type` at the page, with `props` on the event */
    fire: (type: string, props: Record<string, unknown> = {}) =>
      page.dispatchEvent(Object.assign(new Event(type), props)),
    /** Fires `type` at the document */
    fireAtDocument: (type: string) => document.dispatchEvent(new Event(type)),
    [Symbol.dispose]: () => {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
};

/** A fresh copy of the module, as a page load gets */
const loadPage = async (tag: string) =>
  await import(`./bankStore.ts?${tag}`) as typeof import("./bankStore.ts");

/** Lets every pending promise and event handler run */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("a tab whose viewer logged in elsewhere reloads on coming back, even right after a sync", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("login-elsewhere");
  await sync();
  const fetchedBefore = page.fetched.length;

  page.setViewer(Y);
  page.fireAtDocument("visibilitychange");
  await settle();

  assertEquals(page.navigations, ["reload"]);
  assertEquals(page.fetched.length, fetchedBefore);
  assertEquals(page.storage.getItem(BANK_STORE_KEY), null);
});

Deno.test("a tab whose viewer logged out elsewhere leaves for login on coming back", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("logout-elsewhere");
  await sync();

  page.setViewer(null);
  page.fireAtDocument("visibilitychange");
  await settle();

  assertEquals(page.navigations, ["assign:/bank/login"]);
  assertEquals(page.storage.getItem(BANK_STORE_KEY), null);
});

Deno.test("every revalidation first checks whose page it is", async () => {
  const triggers: Array<[string, Record<string, unknown>]> = [
    ["online", {}],
    ["pageshow", { persisted: true }],
    // Another tab wrote its viewer's copy, or dropped it
    ["storage", { key: BANK_STORE_KEY }],
  ];
  for (const [type, props] of triggers) {
    using page = browser({ cookie: X, stored: storeOf(X) });
    const { sync } = await loadPage(`trigger-${type}`);
    await sync();
    const fetchedBefore = page.fetched.length;

    page.setViewer(Y);
    page.fire(type, props);
    await settle();

    assertEquals(page.navigations, ["reload"], type);
    assertEquals(page.fetched.length, fetchedBefore, type);
  }
});

Deno.test("a sync after a write first checks whose page it is", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("write-follow-up");
  await sync();
  const fetchedBefore = page.fetched.length;

  page.setViewer(Y);
  await sync();

  assertEquals(page.navigations, ["reload"]);
  assertEquals(page.fetched.length, fetchedBefore);
});

Deno.test("a sync answered after the viewer changed is not kept", async () => {
  /** Logs Y in while X's sync is under way */
  let switchViewer = () => {};
  using page = browser({
    cookie: X,
    stored: storeOf(X),
    respond: () => {
      switchViewer();
      return Response.json(fullSync(X));
    },
  });
  switchViewer = () => page.setViewer(Y);
  const { subscribe } = await loadPage("late-answer");
  const shown: string[] = [];
  subscribe((store) => shown.push(store.cursor));
  await settle();

  // By then the page knows it isn't X's anymore: it shows nothing more
  assertEquals(shown.includes(fullSync(X).cursor), false);
  assertEquals(page.navigations, ["reload"]);
  assertEquals(page.storage.getItem(BANK_STORE_KEY), null);
});

Deno.test("a write's answer shows at once, before any sync", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { subscribe, update } = await loadPage("write-answer");
  await settle();
  const shown: BankStore[] = [];
  subscribe((store) => shown.push(store));

  update((store) =>
    applyTransactionChange(store, {
      transaction: {
        id: PENDING.id,
        status: "active",
        vouch_count: 2,
        required_vouches: 2,
      },
      balances: [],
    }, { vouched: true })
  );

  const latest = shown[shown.length - 1];
  assertEquals(latest.transactions[PENDING.id].status, "active");
  assertEquals(latest.vouched, [PENDING.id]);
  const stored = JSON.parse(page.storage.getItem(BANK_STORE_KEY) ?? "null");
  assertEquals(stored?.vouched, [PENDING.id]);
});

Deno.test("a write's answer is not applied to another viewer's page", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { subscribe, update } = await loadPage("write-answer-other");
  await settle();
  const shown: BankStore[] = [];
  subscribe((store) => shown.push(store));

  page.setViewer(Y);
  update((store) => ({ ...store, vouched: [PENDING.id] }));

  assertEquals(shown.length, 1);
  assertEquals(page.navigations, ["reload"]);
});

Deno.test("a page loaded without the hint, under a live session, stays and adopts the hint", async () => {
  // e.g. a session from before the hint existed: the probe's answer sets it
  using page = browser({
    cookie: null,
    stored: null,
    respond: () => {
      page.setViewer(X);
      return Response.json(fullSync(X));
    },
  });
  const { firstSync, subscribe } = await loadPage("hintless-live");
  await firstSync;
  const shown: string[] = [];
  subscribe((store) => shown.push(store.viewerKey));

  assertEquals(page.navigations, []);
  // The probe's answer is the first sync: no second request
  assertEquals(page.fetched, ["/bank/api/sync"]);
  assertEquals(shown, [X]);
  const stored = JSON.parse(page.storage.getItem(BANK_STORE_KEY) ?? "null");
  assertEquals(stored?.cursor, fullSync(X).cursor);
});

Deno.test("a page loaded without the hint and without a live session leaves for login", async () => {
  using page = browser({
    cookie: null,
    stored: storeOf(X),
    respond: () => Response.json({ loggedOut: true }, { status: 401 }),
  });
  await loadPage("hintless-dead");
  await settle();

  assertEquals(page.navigations, ["assign:/bank/login"]);
  assertEquals(page.storage.getItem(BANK_STORE_KEY), null);
});

Deno.test("a page whose probe succeeds yet brings no hint leaves for login, once", async () => {
  using page = browser({
    cookie: null,
    stored: null,
    respond: () => Response.json(fullSync(X)),
  });
  await loadPage("hintless-no-hint");
  await settle();

  assertEquals(page.navigations, ["assign:/bank/login"]);
  assertEquals(page.fetched.length, 1);
});

Deno.test("a page loaded without the hint while offline stays, and probes again once online", async () => {
  let online = false;
  using page = browser({
    cookie: null,
    stored: null,
    respond: () => {
      if (!online) throw new TypeError("Failed to fetch");
      page.setViewer(X);
      return Response.json(fullSync(X));
    },
  });
  const { subscribe } = await loadPage("hintless-offline");
  await settle();
  const shown: string[] = [];
  subscribe((store) => shown.push(store.viewerKey));

  assertEquals(page.navigations, []);
  assertEquals(shown, []);

  online = true;
  page.fire("online");
  await settle();

  assertEquals(page.navigations, []);
  assertEquals(shown, [X]);
});

Deno.test("firstSync waits for a sync that succeeds", async () => {
  let failing = true;
  using page = browser({
    cookie: X,
    stored: storeOf(X),
    respond: () =>
      failing
        ? new Response(null, { status: 500 })
        : new Response(null, { status: 304 }),
  });
  const { firstSync } = await loadPage("first-sync-fails");
  let synced = false;
  firstSync.then(() => synced = true);
  await settle();

  assertEquals(synced, false);

  failing = false;
  page.fire("online");
  await settle();

  assertEquals(synced, true);
});

/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
/**
 * Tests of the client store against stand-ins for the browser: a document
 * whose cookie a test changes as another tab would, `localStorage`,
 * `location`, `fetch` and the service worker container. Each test imports a fresh copy of the module, as
 * each page load does.
 *
 * @module
 */
import {
  applyTransactionChange,
  BANK_STORE_KEY,
  type BankStore,
  SYNC_TIMEOUT_MS,
} from "@lib/common/bankStore.ts";
import {
  CONNECTIVITY_EVENT,
  type ConnectivityDetail,
} from "@lib/common/offline.ts";
import { SYNC_MESSAGE } from "@lib/common/push.ts";
import type { SyncPayload } from "@lib/server/sync/payload.ts";
import type { UserInfo } from "@lib/server/viewer.ts";
import { assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";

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
  vouches: {},
});

/** A full sync answer for `viewerKey` holding nothing */
const fullSync = (viewerKey: string): SyncPayload => ({
  cursor: `1.${viewerKey}.7`,
  full: true,
  viewer: viewerOf(viewerKey),
  users: [],
  transactions: [],
  vouches: [],
  counts: { users: 0, transactions: 0, vouches: 0 },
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
  "navigator",
  "addEventListener",
  "dispatchEvent",
] as const;

/**
 * Puts stand-ins for the browser in place, with the viewer hint `cookie`
 * and `stored` in `localStorage`. `respond` answers each fetch; by default
 * nothing changed. Service workers are available unless `workers` is
 * false; registering one installs none. Disposing it puts the real globals
 * back.
 */
const browser = (
  {
    cookie,
    stored,
    respond = () => new Response(null, { status: 304 }),
    workers = true,
  }: {
    cookie: string | null;
    stored: BankStore | null;
    respond?: (init?: RequestInit) => Response | Promise<Response>;
    workers?: boolean;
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
  const container = Object.assign(new EventTarget(), {
    controller: null,
    register: () => Promise.resolve({ active: null }),
  });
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
  define("fetch", (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    fetched.push(url.pathname + url.search);
    // A `respond` that throws rejects, as a fetch failing to arrive does
    return Promise.resolve().then(() => respond(init));
  });
  define("navigator", workers ? { serviceWorker: container } : {});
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
    /** Posts `data` to the page, as its service worker does */
    postFromWorker: (data: unknown) =>
      container.dispatchEvent(new MessageEvent("message", { data })),
    /** Fires `type` at the document */
    fireAtDocument: (type: string) => document.dispatchEvent(new Event(type)),
    /** Shows or hides the page, as switching tabs or apps does */
    setVisibility: (state: "visible" | "hidden") => {
      document.visibilityState = state;
      document.dispatchEvent(new Event("visibilitychange"));
    },
    /** The connectivity the store reports, from now on */
    reports: () => {
      const reports: ConnectivityDetail[] = [];
      page.addEventListener(CONNECTIVITY_EVENT, (event) => {
        reports.push((event as CustomEvent<ConnectivityDetail>).detail);
      });
      return reports;
    },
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
  const own = { [PENDING.id]: [latest.viewer.userId] };
  assertEquals(latest.vouches, own);
  const stored = JSON.parse(page.storage.getItem(BANK_STORE_KEY) ?? "null");
  assertEquals(stored?.vouches, own);
});

Deno.test("a write's answer is not applied to another viewer's page", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { subscribe, update } = await loadPage("write-answer-other");
  await settle();
  const shown: BankStore[] = [];
  subscribe((store) => shown.push(store));

  page.setViewer(Y);
  update((store) => ({
    ...store,
    vouches: { [PENDING.id]: [store.viewer.userId] },
  }));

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

/** A fetch failing to arrive, as offline */
const unreachable = (): Response => {
  throw new TypeError("Failed to fetch");
};

Deno.test("syncs report whether they reached the server, whatever it answered", async () => {
  let answer: "none" | "error" | "unchanged" = "none";
  const stored = { ...storeOf(X), syncedAt: 1_000 };
  using page = browser({
    cookie: X,
    stored,
    respond: () =>
      answer === "none"
        ? unreachable()
        : new Response(null, { status: answer === "error" ? 500 : 304 }),
  });
  const { sync } = await loadPage("connectivity");
  await settle();
  const reports = page.reports();

  await sync();
  answer = "error";
  await sync();

  assertEquals(reports, [
    { reach: "unreachable", syncedAt: 1_000 },
    { reach: "answered", syncedAt: 1_000 },
  ]);
});

Deno.test("a probe reports when it can't reach the server", async () => {
  using page = browser({ cookie: null, stored: null, respond: unreachable });
  const { sync } = await loadPage("connectivity-probe");
  await settle();
  const reports = page.reports();

  await sync();

  assertEquals(reports, [{ reach: "unreachable", syncedAt: null }]);
});

Deno.test("a sync that can't reach the server is retried, backing off, until it answers", async () => {
  using time = new FakeTime();
  let failures = 3;
  using page = browser({
    cookie: X,
    stored: storeOf(X),
    respond: () =>
      failures-- > 0 ? unreachable() : new Response(null, { status: 304 }),
  });
  await loadPage("retry");
  await time.tickAsync(0);
  assertEquals(page.fetched.length, 1);

  await time.tickAsync(1_999);
  assertEquals(page.fetched.length, 1);
  await time.tickAsync(1);
  assertEquals(page.fetched.length, 2);
  await time.tickAsync(5_000);
  assertEquals(page.fetched.length, 3);
  await time.tickAsync(15_000);
  assertEquals(page.fetched.length, 4); // Answered

  await time.tickAsync(120_000);
  assertEquals(page.fetched.length, 4);
});

Deno.test("a hidden page doesn't retry; coming back into view syncs at once", async () => {
  using time = new FakeTime();
  using page = browser({ cookie: X, stored: storeOf(X), respond: unreachable });
  page.setVisibility("hidden");
  await loadPage("retry-hidden");
  await time.tickAsync(0);

  await time.tickAsync(20_000);
  assertEquals(page.fetched.length, 1);

  // Within RESYNC_AFTER_MS of loading: only the failure makes it sync
  page.setVisibility("visible");
  await time.tickAsync(0);
  assertEquals(page.fetched.length, 2);
});

Deno.test("a sync left unanswered counts as unreachable once it times out", async () => {
  using time = new FakeTime();
  let aborted = false;
  using page = browser({
    cookie: X,
    stored: storeOf(X),
    // A connection that never answers, until the request is given up on
    respond: (init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal?.reason);
        })
      ),
  });
  const reports = page.reports();
  await loadPage("timeout");

  await time.tickAsync(SYNC_TIMEOUT_MS - 1);
  assertEquals(reports, []);
  await time.tickAsync(1);
  await time.tickAsync(0); // The rejection's own hops

  assertEquals(aborted, true);
  assertEquals(reports.map(({ reach }) => reach), ["unreachable"]);
});

Deno.test("a sync whose answer stalls after its headers counts as unreachable, and later syncs still run", async () => {
  using time = new FakeTime();
  let stall = true;
  using page = browser({
    cookie: X,
    stored: storeOf(X),
    // Headers arrive, the body never finishes; giving up on the request
    // errors the body, as a real fetch's does
    respond: (init) => {
      if (!stall) return new Response(null, { status: 304 });
      const body = new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('{"cursor":'));
          init?.signal?.addEventListener(
            "abort",
            () => controller.error(init.signal?.reason),
          );
        },
      });
      return new Response(body, {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  const reports = page.reports();
  const { sync } = await loadPage("stalled-body");

  await time.tickAsync(SYNC_TIMEOUT_MS);
  await time.tickAsync(0);
  assertEquals(reports.map(({ reach }) => reach), ["unreachable"]);

  stall = false;
  const synced = sync();
  await time.tickAsync(0);
  assertEquals(await synced, true);
  assertEquals(page.fetched.length, 2);
});

Deno.test("a push's doorbell syncs at once, even right after a sync", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("doorbell");
  await sync();
  const fetchedBefore = page.fetched.length;

  // Coming back into view this soon doesn't sync…
  page.fireAtDocument("visibilitychange");
  await settle();
  assertEquals(page.fetched.length, fetchedBefore);

  // …but the doorbell does, once
  page.postFromWorker(SYNC_MESSAGE);
  await settle();
  assertEquals(page.fetched.length, fetchedBefore + 1);
});

Deno.test("other messages from the worker don't sync", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("foreign-messages");
  await sync();
  const fetchedBefore = page.fetched.length;

  for (const data of [null, "bank:sync", { type: "bank:other" }]) {
    page.postFromWorker(data);
  }
  await settle();

  assertEquals(page.fetched.length, fetchedBefore);
});

Deno.test("the doorbell first checks whose page it is", async () => {
  using page = browser({ cookie: X, stored: storeOf(X) });
  const { sync } = await loadPage("doorbell-viewer");
  await sync();
  const fetchedBefore = page.fetched.length;

  page.setViewer(Y);
  page.postFromWorker(SYNC_MESSAGE);
  await settle();

  assertEquals(page.navigations, ["reload"]);
  assertEquals(page.fetched.length, fetchedBefore);
});

Deno.test("a browser without service workers still syncs", async () => {
  using page = browser({ cookie: X, stored: storeOf(X), workers: false });
  const { sync } = await loadPage("no-workers");

  assertEquals(await sync(), true);
  assertEquals(page.fetched.length > 0, true);
});

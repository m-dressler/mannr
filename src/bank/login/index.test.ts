/// <reference lib="deno.ns" />
/// <reference path="../../types.d.ts" />
/**
 * Tests of the login page's script against stand-ins for the browser: the
 * viewer hint cookie, `localStorage` and `location`. Each test imports a
 * fresh copy of the module, as each page load does.
 *
 * @module
 */
import {
  BANK_STORE_KEY,
  type BankStore,
  RETIRED_STORE_KEYS,
} from "@lib/common/bankStore.ts";
import { assertEquals } from "@std/assert";

/** `viewerKey`'s synced copy of the bank, as the store keeps it */
const copyOf = (viewerKey: string): BankStore => ({
  viewerKey,
  cursor: `1.${viewerKey}.5`,
  syncedAt: 0,
  viewer: {} as BankStore["viewer"],
  users: {},
  transactions: {},
  vouches: {},
});

/** The globals the browser stand-ins replace, to put back after a test */
const REPLACED = [
  "document",
  "localStorage",
  "location",
  "addEventListener",
] as const;

/**
 * Puts stand-ins for the browser in place, with the viewer hint `cookie`
 * (none if `null`) and `copy` stored as the bank (`"{}"` by default), old
 * keys too. Disposing it puts the real globals back.
 */
const browser = (cookie: string | null, copy = "{}") => {
  const originals = REPLACED.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  const storage = new Map<string, string>([
    [BANK_STORE_KEY, copy],
    ...RETIRED_STORE_KEYS.map((key): [string, string] => [key, "{}"]),
    ["unrelated", "kept"],
  ]);
  const navigations: string[] = [];
  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });
  define("document", {
    cookie: cookie === null ? "" : `bank_viewer=${cookie}`,
  });
  define("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => void storage.delete(key),
  });
  const page = new EventTarget();
  define("addEventListener", page.addEventListener.bind(page));
  define("location", {
    replace: (url: string) => navigations.push(`replace:${url}`),
    assign: (url: string) => navigations.push(`assign:${url}`),
  });
  return {
    storage,
    navigations,
    /** Logs in as `viewerKey` meanwhile, as another tab would */
    setViewer: (viewerKey: string) => {
      (globalThis.document as { cookie: string }).cookie =
        `bank_viewer=${viewerKey}`;
    },
    /** Shows the page again, `persisted` if from the back/forward cache */
    show: (persisted: boolean) =>
      page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })),
    [Symbol.dispose]: () => {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    },
  };
};

/** A fresh copy of the module, as a page load gets */
const loadPage = async (tag: string) => await import(`./index.ts?${tag}`);

Deno.test("login page: without a viewer it drops every copy of the bank", async () => {
  // Whoever logs in next must never find the last viewer's private data
  using page = browser(null);

  await loadPage("logged-out");

  assertEquals([...page.storage.keys()], ["unrelated"]);
  assertEquals(page.navigations, []);
});

Deno.test("login page: someone logged in is sent to the bank, their copy kept", async () => {
  using page = browser("1.0", JSON.stringify(copyOf("1.0")));

  await loadPage("logged-in");

  assertEquals(page.navigations, ["replace:/bank"]);
  assertEquals(page.storage.has(BANK_STORE_KEY), true);
});

Deno.test("login page: a viewer hint without its own copy shows the form", async () => {
  // A 401 or 403 drops the copy before sending a page here, while the hint
  // may outlive it: a session cookie gone missing, or a banned viewer. The
  // bank would only send them back
  for (const copy of ["{}", JSON.stringify(copyOf("2.0"))]) {
    using page = browser("1.0", copy);

    await loadPage(`no-own-copy-${copy.length}`);

    assertEquals(page.navigations, [], copy);
    assertEquals([...page.storage.keys()], ["unrelated"], copy);
  }
});

Deno.test("login page: shown again from the back/forward cache, it checks again", async () => {
  using page = browser(null);
  await loadPage("bfcache");

  page.setViewer("1.0");
  page.storage.set(BANK_STORE_KEY, JSON.stringify(copyOf("1.0")));
  page.show(false);
  assertEquals(page.navigations, []);
  page.show(true);

  assertEquals(page.navigations, ["replace:/bank"]);
});

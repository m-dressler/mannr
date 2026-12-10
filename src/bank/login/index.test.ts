/// <reference lib="deno.ns" />
/// <reference path="../../types.d.ts" />
/**
 * Tests of the login page's script against stand-ins for the browser: the
 * viewer hint cookie, `localStorage` and `location`. Each test imports a
 * fresh copy of the module, as each page load does.
 *
 * @module
 */
import { BANK_STORE_KEY, RETIRED_STORE_KEYS } from "@lib/common/bankStore.ts";
import { assertEquals } from "@std/assert";

/** The globals the browser stand-ins replace, to put back after a test */
const REPLACED = ["document", "localStorage", "location"] as const;

/**
 * Puts stand-ins for the browser in place, with the viewer hint `cookie`
 * (none if `null`) and a copy of the bank stored, old keys included.
 * Disposing it puts the real globals back.
 */
const browser = (cookie: string | null) => {
  const originals = REPLACED.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  const storage = new Map<string, string>([
    [BANK_STORE_KEY, "{}"],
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
  define("location", {
    replace: (url: string) => navigations.push(`replace:${url}`),
    assign: (url: string) => navigations.push(`assign:${url}`),
  });
  return {
    storage,
    navigations,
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
  // A dead session's first sync answers 401, which clears the hint and
  // sends them back here: no loop
  using page = browser("1.0");

  await loadPage("logged-in");

  assertEquals(page.navigations, ["replace:/bank"]);
  assertEquals(page.storage.has(BANK_STORE_KEY), true);
});

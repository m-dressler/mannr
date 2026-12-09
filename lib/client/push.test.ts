/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
/**
 * Tests of reading this device's push state against stand-ins for the
 * browser: a granted notification permission, a worker registration with a
 * push subscription, and `fetch` for the push route.
 *
 * @module
 */
import { assertEquals, assertRejects } from "@std/assert";
// Imported before any stand-in exists: without `navigator.serviceWorker`,
// importing registers nothing
import { getPushDevice } from "./push.ts";

const ENDPOINT = "https://push.example/abc";

/** The globals the stand-ins replace, to put back after a test */
const REPLACED = ["window", "Notification", "PushManager", "fetch"] as const;

/** Puts the stand-ins in place, answering push status requests by `respond` */
const browser = (respond: () => Response) => {
  const originals = REPLACED.map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );
  const navigatorOriginal = Object.getOwnPropertyDescriptor(
    navigator,
    "serviceWorker",
  );
  const define = (target: object, name: string, value: unknown) =>
    Object.defineProperty(target, name, {
      value,
      configurable: true,
      writable: true,
    });
  define(globalThis, "window", globalThis);
  define(globalThis, "Notification", { permission: "granted" });
  define(globalThis, "PushManager", class {});
  define(navigator, "serviceWorker", {
    getRegistration: () =>
      Promise.resolve({
        pushManager: {
          getSubscription: () => Promise.resolve({ endpoint: ENDPOINT }),
        },
      }),
  });
  define(globalThis, "fetch", () => Promise.resolve().then(respond));
  return {
    [Symbol.dispose]: () => {
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
      if (navigatorOriginal) {
        Object.defineProperty(navigator, "serviceWorker", navigatorOriginal);
      } else Reflect.deleteProperty(navigator, "serviceWorker");
    },
  };
};

Deno.test("getPushDevice: a subscription the server knows is on", async () => {
  using _browser = browser(() =>
    Response.json({ subscribed: true, publicKey: "k" })
  );

  assertEquals(await getPushDevice(), { state: "on", endpoint: ENDPOINT });
});

Deno.test("getPushDevice: with the server out of reach the state is unknown, the endpoint kept", async () => {
  // Offline isn't broken: the page says it's offline, and asks again later
  using _browser = browser(() => {
    throw new TypeError("Failed to fetch");
  });

  assertEquals(await getPushDevice(), { state: "unknown", endpoint: ENDPOINT });
});

Deno.test("getPushDevice: a server error still fails", async () => {
  using _browser = browser(() => new Response(null, { status: 500 }));

  await assertRejects(() => getPushDevice(), Error, "push status");
});

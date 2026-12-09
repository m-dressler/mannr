/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from "@std/assert";
import {
  cacheNameFor,
  isStaleCache,
  precacheBuild,
  precachedUrlFor,
  type PrecacheManifest,
} from "./precache.ts";

const ORIGIN = "https://mannr.org";

/** A manifest like the site's */
const MANIFEST: PrecacheManifest = {
  buildId: "abc123",
  shells: [
    "/bank/",
    "/bank/about/",
    "/bank/banned/",
    "/bank/invite/",
    "/bank/me/",
    "/bank/user/",
  ],
  assets: [
    "/style.css?v=css1",
    "/js/toast.js?v=toast1",
    "/manifest.json?v=m1",
  ],
  rewrites: [{ pattern: "^/bank/users/[^/]+/?$", shell: "/bank/user/" }],
};

/** A navigation to `path` */
const navigate = (path: string, origin = ORIGIN) => ({
  method: "GET",
  mode: "navigate",
  url: origin + path,
});

/** A subresource fetch of `path` */
const load = (path: string, method = "GET", origin = ORIGIN) => ({
  method,
  mode: "no-cors",
  url: origin + path,
});

Deno.test("precachedUrlFor: a navigation to a shell, with or without its slash, is answered by it", () => {
  assertEquals(
    precachedUrlFor(navigate("/bank/me/"), ORIGIN, MANIFEST),
    "/bank/me/",
  );
  assertEquals(
    precachedUrlFor(navigate("/bank/me"), ORIGIN, MANIFEST),
    "/bank/me/",
  );
  assertEquals(
    precachedUrlFor(navigate("/bank/invite"), ORIGIN, MANIFEST),
    "/bank/invite/",
  );
});

Deno.test("precachedUrlFor: /bank and /bank/ are the index shell", () => {
  assertEquals(precachedUrlFor(navigate("/bank"), ORIGIN, MANIFEST), "/bank/");
  assertEquals(precachedUrlFor(navigate("/bank/"), ORIGIN, MANIFEST), "/bank/");
});

Deno.test("precachedUrlFor: a user's page is the user shell, its query left to the page", () => {
  for (
    const path of [
      "/bank/users/42",
      "/bank/users/42/",
      "/bank/users/42?direction=outgoing",
    ]
  ) {
    assertEquals(
      precachedUrlFor(navigate(path), ORIGIN, MANIFEST),
      "/bank/user/",
      path,
    );
  }
});

Deno.test("precachedUrlFor: a rewrite matches one path segment only", () => {
  assertEquals(
    precachedUrlFor(navigate("/bank/users/"), ORIGIN, MANIFEST),
    null,
  );
  assertEquals(
    precachedUrlFor(navigate("/bank/users/42/x"), ORIGIN, MANIFEST),
    null,
  );
});

Deno.test("precachedUrlFor: unknown bank paths go to the network", () => {
  assertEquals(precachedUrlFor(navigate("/bank/nope"), ORIGIN, MANIFEST), null);
  assertEquals(
    precachedUrlFor(navigate("/bank/index.html"), ORIGIN, MANIFEST),
    null,
  );
});

Deno.test("precachedUrlFor: the API, logging in and logging out are never answered", () => {
  for (
    const path of [
      "/bank/api/sync",
      "/bank/api/sync?since=1",
      "/bank/api/users/1/transactions",
      "/bank/login",
      "/bank/login/",
      "/bank/login/token?t=x",
      "/bank/logout",
    ]
  ) {
    assertEquals(precachedUrlFor(navigate(path), ORIGIN, MANIFEST), null, path);
    assertEquals(precachedUrlFor(load(path), ORIGIN, MANIFEST), null, path);
  }
});

Deno.test("precachedUrlFor: precached assets are answered by their exact URL", () => {
  assertEquals(
    precachedUrlFor(load("/style.css?v=css1"), ORIGIN, MANIFEST),
    "/style.css?v=css1",
  );
  assertEquals(
    precachedUrlFor(load("/manifest.json?v=m1"), ORIGIN, MANIFEST),
    "/manifest.json?v=m1",
  );
});

Deno.test("precachedUrlFor: another version of an asset goes to the network", () => {
  assertEquals(
    precachedUrlFor(load("/style.css?v=css2"), ORIGIN, MANIFEST),
    null,
  );
  assertEquals(precachedUrlFor(load("/style.css"), ORIGIN, MANIFEST), null);
});

Deno.test("precachedUrlFor: a shell fetched as a subresource goes to the network", () => {
  assertEquals(precachedUrlFor(load("/bank/me/"), ORIGIN, MANIFEST), null);
});

Deno.test("precachedUrlFor: only GETs are answered", () => {
  assertEquals(
    precachedUrlFor(load("/style.css?v=css1", "HEAD"), ORIGIN, MANIFEST),
    null,
  );
  assertEquals(
    precachedUrlFor(
      { ...navigate("/bank/me/"), method: "POST" },
      ORIGIN,
      MANIFEST,
    ),
    null,
  );
});

Deno.test("precachedUrlFor: other origins are never answered", () => {
  const other = "https://www.gravatar.com";
  assertEquals(
    precachedUrlFor(load("/style.css?v=css1", "GET", other), ORIGIN, MANIFEST),
    null,
  );
  assertEquals(
    precachedUrlFor(navigate("/bank/", other), ORIGIN, MANIFEST),
    null,
  );
});

Deno.test("precachedUrlFor: a rewrite to a shell that isn't precached goes to the network", () => {
  const manifest = { ...MANIFEST, shells: ["/bank/"] };
  assertEquals(
    precachedUrlFor(navigate("/bank/users/42"), ORIGIN, manifest),
    null,
  );
});

Deno.test("cacheNameFor/isStaleCache: only the bank's caches of other builds are stale", () => {
  const current = cacheNameFor("abc123");
  assertEquals(isStaleCache(current, "abc123"), false);
  assertEquals(isStaleCache(cacheNameFor("old"), "abc123"), true);
  // Caches the app doesn't own are left alone
  assertEquals(isStaleCache("something-else", "abc123"), false);
});

/**
 * A `CacheStorage` over maps, holding caches `existing`, and a fetch
 * answering each URL with its body, or 500 for those in `failing`
 */
const fakeCaches = (existing: string[], failing: string[] = []) => {
  const stores = new Map<string, Map<string, Response>>(
    existing.map((name) => [name, new Map()]),
  );
  return {
    stores,
    caches: {
      has: (name: string) => Promise.resolve(stores.has(name)),
      open: (name: string) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name)!;
        return Promise.resolve({
          put: (url: string, response: Response) => {
            store.set(url, response);
            return Promise.resolve();
          },
        });
      },
      delete: (name: string) => Promise.resolve(stores.delete(name)),
    },
    fetch: (url: string) =>
      Promise.resolve(
        failing.includes(url)
          ? new Response("fail", { status: 500 })
          : new Response(`body of ${url}`),
      ),
  };
};

Deno.test("precacheBuild: stores every file in the build's cache", async () => {
  const { stores, caches, fetch } = fakeCaches([]);
  await precacheBuild({ caches, fetch }, "bank-new", ["/bank/", "/a.css?v=1"]);

  assertEquals([...stores.get("bank-new")!.keys()], ["/bank/", "/a.css?v=1"]);
  assertEquals(
    await stores.get("bank-new")!.get("/bank/")!.text(),
    "body of /bank/",
  );
});

Deno.test("precacheBuild: a failure stores nothing and drops the cache it created", async () => {
  const { stores, caches, fetch } = fakeCaches(["bank-old"], ["/a.css?v=1"]);
  await assertRejects(
    () =>
      precacheBuild({ caches, fetch }, "bank-new", ["/bank/", "/a.css?v=1"]),
    Error,
    "/a.css?v=1",
  );

  assertEquals([...stores.keys()], ["bank-old"]);
});

Deno.test("precacheBuild: a failure never deletes a cache that existed before", async () => {
  // Another worker may serve from it
  const { stores, caches, fetch } = fakeCaches(["bank-same"], ["/a.css?v=1"]);
  stores.get("bank-same")!.set("/bank/", new Response("live"));
  await assertRejects(() =>
    precacheBuild({ caches, fetch }, "bank-same", ["/bank/", "/a.css?v=1"])
  );

  assertEquals(await stores.get("bank-same")!.get("/bank/")!.text(), "live");
});

Deno.test("precacheBuild: a redirected response is stored as a plain one", async () => {
  const { stores, caches } = fakeCaches([]);
  const redirected = new Response("shell");
  Object.defineProperty(redirected, "redirected", { value: true });
  await precacheBuild(
    { caches, fetch: () => Promise.resolve(redirected) },
    "bank-new",
    ["/bank/me/"],
  );

  const stored = stores.get("bank-new")!.get("/bank/me/")!;
  assertEquals(stored.redirected, false);
  assertEquals(await stored.text(), "shell");
});

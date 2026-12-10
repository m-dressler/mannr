/**
 * What the app's service worker (`src/sw.ts`) keeps for offline use, and
 * which requests it answers from it: the contract between the build, which
 * writes the {@link PrecacheManifest} into `/sw.js` (`lib/build/precache.ts`),
 * and the worker, which reads it.
 *
 * The worker only ever answers page navigations with a precached page shell
 * and precached assets by their exact URL. Everything else, data above all,
 * goes to the network untouched: the shells are static and the viewer's data
 * lives in the store (`lib/client/bankStore.ts`).
 *
 * @module
 */

/** The app's service worker and the pages it serves: the manifest's scope */
export const SERVICE_WORKER = { url: "/sw.js", scope: "/bank" } as const;

/**
 * The global the build defines the {@link PrecacheManifest} as, ahead of the
 * worker's own code
 */
export const PRECACHE_GLOBAL = "PRECACHE_MANIFEST";

/**
 * One build's precached files.
 *
 * - `buildId` fingerprints every precached file's contents, so it changes,
 *   and with it the bytes of `/sw.js`, whenever any of them changes.
 * - `shells` are the static pages under the worker's scope, by path
 *   (`/bank/`, `/bank/me/`).
 * - `assets` are the same-origin files the shells reference, by path and
 *   query, cache-busting `?v=` included (`/style.css?v=…`).
 * - `rewrites` serve one shell for many paths: a regular expression source
 *   over the pathname, and the shell (`/bank/users/<id>` → `/bank/user/`).
 */
export type PrecacheManifest = {
  buildId: string;
  shells: string[];
  assets: string[];
  rewrites: { pattern: string; shell: string }[];
};

/** Prefix of the names of the caches the worker owns */
const CACHE_PREFIX = "bank-";

/** The name of the cache holding build `buildId`'s precached files */
export const cacheNameFor = (buildId: string): string => CACHE_PREFIX + buildId;

/**
 * Whether cache `name` holds another build's files than `buildId`'s: one
 * the worker owns, which a new worker deletes once it takes over
 */
export const isStaleCache = (name: string, buildId: string): boolean =>
  name.startsWith(CACHE_PREFIX) && name !== cacheNameFor(buildId);

/** The parts of a `Request` that decide whether the worker answers it */
export type PrecacheRequest = { method: string; mode: string; url: string };

/**
 * The shell that answers a navigation to `pathname`: the shell itself, with
 * or without its trailing slash, or one a rewrite maps it to; `null` if none
 */
const shellFor = (pathname: string, manifest: PrecacheManifest) => {
  const { shells, rewrites } = manifest;
  if (shells.includes(pathname)) return pathname;
  if (shells.includes(pathname + "/")) return pathname + "/";
  const rewrite = rewrites.find(({ pattern }) =>
    new RegExp(pattern).test(pathname)
  );
  return rewrite && shells.includes(rewrite.shell) ? rewrite.shell : null;
};

/**
 * The precached URL that answers `request`, made by a page of `origin`, or
 * `null` if it goes to the network: only GETs to `origin`, navigations by a
 * shell (see {@link PrecacheManifest}), anything else by an asset of the
 * exact same URL.
 */
export const precachedUrlFor = (
  request: PrecacheRequest,
  origin: string,
  manifest: PrecacheManifest,
): string | null => {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  if (url.origin !== origin) return null;

  if (request.mode === "navigate") return shellFor(url.pathname, manifest);
  const asset = url.pathname + url.search;
  return manifest.assets.includes(asset) ? asset : null;
};

/**
 * The parts of the Cache API (`caches`) and of `fetch` that precaching uses,
 * passed in so it runs, and is tested, outside a worker
 */
export type PrecacheDeps = {
  caches: {
    has(name: string): Promise<boolean>;
    open(
      name: string,
    ): Promise<{ put(url: string, response: Response): Promise<void> }>;
    delete(name: string): Promise<boolean>;
  };
  fetch(url: string): Promise<Response>;
};

/**
 * `response` as served from the cache: browsers refuse to answer a
 * navigation with a response that was redirected to, so one is copied into
 * a fresh one
 */
const toCacheable = async (response: Response): Promise<Response> =>
  response.redirected
    ? new Response(await response.blob(), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
    : response;

/**
 * Fetches every one of `urls` and only then stores them all in cache
 * `cacheName`: a build is cached whole or not at all, so a failed install
 * leaves the old worker serving the old build. Rejects if any fetch fails
 * or isn't `ok`, deleting the cache if it created it; a cache that existed
 * before may be another worker's, so it is never deleted.
 */
export const precacheBuild = async (
  { caches, fetch }: PrecacheDeps,
  cacheName: string,
  urls: readonly string[],
): Promise<void> => {
  const existed = await caches.has(cacheName);
  try {
    const responses = await Promise.all(urls.map(async (url) => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Couldn't precache ${url}: ${response.status}`);
      }
      return [url, await toCacheable(response)] as const;
    }));
    const cache = await caches.open(cacheName);
    await Promise.all(
      responses.map(([url, response]) => cache.put(url, response)),
    );
  } catch (error) {
    if (!existed) await caches.delete(cacheName);
    throw error;
  }
};

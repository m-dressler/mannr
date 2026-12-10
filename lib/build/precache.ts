/**
 * @module lib/build/precache.ts
 * @description What the service worker precaches, derived from the build.
 *
 * The shells are the built pages under the worker's scope that no Function
 * serves; the assets are every same-origin file those pages reference, read
 * from their built HTML with the exact cache-busting `?v=` URLs they load.
 * Assets also include the icons a linked web app manifest lists, which
 * browsers fetch on reading it, offline too.
 * The resulting {@link PrecacheManifest} is written into `/sw.js` by
 * `+plugin.ts`, so a change to any precached file changes the worker's bytes
 * and browsers install the new build.
 */
import {
  PRECACHE_GLOBAL,
  type PrecacheManifest,
  SERVICE_WORKER,
} from "@lib/common/precache.ts";
import { encodeBase64Url } from "@std/encoding/base64url";
import { attributeValue, ROOT_RELATIVE } from "./html.ts";
import { isServedByFunction } from "./routes.ts";

/**
 * The attribute naming the file each tag loads: the tags cf-page cache-busts
 * (and so stamps with `?v=`)
 */
const ASSET_ATTRIBUTES: Readonly<Record<string, string>> = {
  script: "src",
  link: "href",
  img: "src",
  source: "src",
  video: "src",
  audio: "src",
  track: "src",
};

/**
 * The `rel`s of a `<link>` that loads a file the page needs; others, like
 * `canonical` or `alternate`, name pages
 */
const ASSET_LINK_RELS = new Set([
  "stylesheet",
  "icon",
  "apple-touch-icon",
  "manifest",
  "preload",
  "modulepreload",
]);

/** An opening tag that may load a file, its name and its attributes */
const ASSET_TAG = /<(script|link|img|source|video|audio|track)\b([^>]*)>/gi;

/**
 * The same-origin files `html` loads, in order and each once, as written
 * (path and query): scripts, stylesheets, icons, the web app manifest and
 * media. Markup within inline scripts and comments is not the page's, and
 * relative URLs are skipped: cf-page writes every asset root-relative.
 */
export const extractAssetUrls = (html: string): string[] => {
  const markup = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, "$1</script>");

  const urls = [...markup.matchAll(ASSET_TAG)].flatMap(
    ([, tag, attributes]) => {
      const name = tag.toLowerCase();
      if (name === "link") {
        const rels = (attributeValue(attributes, "rel") ?? "").toLowerCase()
          .split(/\s+/);
        if (!rels.some((rel) => ASSET_LINK_RELS.has(rel))) return [];
      }
      const url = attributeValue(attributes, ASSET_ATTRIBUTES[name]);
      return url && ROOT_RELATIVE.test(url) ? [url] : [];
    },
  );
  return [...new Set(urls)];
};

/** The same-origin web app manifests `html` links, as written */
const extractManifestUrls = (html: string): string[] =>
  [...html.matchAll(/<link\b([^>]*)>/gi)].flatMap(([, attributes]) => {
    const rels = (attributeValue(attributes, "rel") ?? "").toLowerCase()
      .split(/\s+/);
    const url = attributeValue(attributes, "href");
    return rels.includes("manifest") && url && ROOT_RELATIVE.test(url)
      ? [url]
      : [];
  });

/**
 * The same-origin icons the web app manifest `json` lists, each once:
 * browsers fetch them on reading it. Icons of other origins and malformed
 * entries are skipped, as the manifest's own consumers would skip them.
 */
export const extractManifestIconUrls = (json: string): string[] => {
  const { icons } = JSON.parse(json) as { icons?: unknown };
  const urls = (Array.isArray(icons) ? icons : []).flatMap((icon) => {
    const src = typeof icon === "object" && icon !== null && "src" in icon
      ? icon.src
      : null;
    return typeof src === "string" && ROOT_RELATIVE.test(src) ? [src] : [];
  });
  return [...new Set(urls)];
};

/**
 * The path a page built to `outPath` is served at, if it is a shell: a page
 * under the worker's scope, of the default language (others live under
 * `/<language>/`, outside it), that no Function serves in production (like
 * logging in). `null` otherwise.
 */
export const shellPathFor = (outPath: string): string | null => {
  if (!outPath.startsWith(SERVICE_WORKER.scope + "/")) return null;
  if (!outPath.endsWith(".html")) return null;
  const path = outPath.replace(/(^|\/)index\.html$/, "$1");
  return isServedByFunction(path) ? null : path;
};

/** The SHA-256 of `content`, base64url-encoded */
export const fingerprint = async (
  content: string | BufferSource,
): Promise<string> => {
  const bytes = typeof content === "string"
    ? new TextEncoder().encode(content)
    : content;
  return encodeBase64Url(await crypto.subtle.digest("SHA-256", bytes));
};

/** Length of a build id: 96 bits of the fingerprint, plenty to tell builds apart */
const BUILD_ID_LENGTH = 16;

/**
 * The {@link PrecacheManifest} of `shells`, the built pages to precache by
 * the path they are served at: them, every asset they reference (see
 * {@link extractAssetUrls}) and the icons of the web app manifests they link
 * (read through `textOf`, see {@link extractManifestIconUrls}), and
 * `rewrites` to them.
 *
 * The build id fingerprints the shells' HTML, each asset's contents, as
 * `fingerprintOf` tells them by pathname, and the `worker`'s own built code.
 * An asset's `?v=` can't stand in for its contents, as cf-page derives it
 * from the source file, not the built one. The worker's code counts as a new
 * worker must never share the old one's cache: it would fill the cache the
 * old one serves from, or delete it on failing to install.
 *
 * Rejects, failing the build, for an asset or icon the build lacks or a rewrite to a
 * shell that isn't precached: the worker could never install, or would serve
 * the network where it should serve a shell.
 */
export const toPrecacheManifest = async (
  { shells, fingerprintOf, textOf, rewrites, worker }: {
    shells: readonly { path: string; html: string }[];
    fingerprintOf: (pathname: string) => string | null | Promise<string | null>;
    /** The built text of the file at `pathname`, `null` if the build lacks it */
    textOf: (pathname: string) => string | null | Promise<string | null>;
    rewrites: PrecacheManifest["rewrites"];
    worker: string;
  },
): Promise<PrecacheManifest> => {
  const sortedShells = [...shells].sort((a, b) => a.path < b.path ? -1 : 1);
  const shellPaths = sortedShells.map(({ path }) => path);

  const strayRewrites = rewrites.filter(({ shell }) =>
    !shellPaths.includes(shell)
  );
  if (strayRewrites.length > 0) {
    throw new Error(
      `Rewrites to shells that aren't precached: ${
        strayRewrites.map(({ shell }) => shell).join(", ")
      }`,
    );
  }

  const manifestUrls = [
    ...new Set(sortedShells.flatMap(({ html }) => extractManifestUrls(html))),
  ];
  // A manifest the build lacks fails below, as an asset
  const iconUrls = await Promise.all(manifestUrls.map(async (url) => {
    const json = await textOf(url.split("?")[0]);
    return json === null ? [] : extractManifestIconUrls(json);
  }));
  const assets = [
    ...new Set([
      ...sortedShells.flatMap(({ html }) => extractAssetUrls(html)),
      ...iconUrls.flat(),
    ]),
  ].sort();
  const assetFingerprints = await Promise.all(
    assets.map(async (url) => [url, await fingerprintOf(url.split("?")[0])]),
  );
  const missing = assetFingerprints.filter(([, print]) => print === null);
  if (missing.length > 0) {
    throw new Error(
      `Shells reference files the build lacks: ${
        missing.map(([url]) => url).join(", ")
      }`,
    );
  }

  const shellFingerprints = await Promise.all(
    sortedShells.map(async ({ path, html }) => [path, await fingerprint(html)]),
  );
  const buildId = (await fingerprint(
    JSON.stringify([
      ["worker", await fingerprint(worker)],
      ...shellFingerprints,
      ...assetFingerprints,
    ]),
  )).slice(0, BUILD_ID_LENGTH);

  return { buildId, shells: shellPaths, assets, rewrites };
};

/**
 * The worker's built `source` with `manifest` defined ahead of it, as the
 * global the worker reads (see `PRECACHE_GLOBAL`)
 */
export const injectManifest = (
  source: string,
  manifest: PrecacheManifest,
): string =>
  `self[${JSON.stringify(PRECACHE_GLOBAL)}]=${JSON.stringify(manifest)};\n` +
  source;

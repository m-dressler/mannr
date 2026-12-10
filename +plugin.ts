/// <reference lib="deno.ns" />
/**
 * @module +plugin.ts
 * @description Build plugin that gives the site its crawlable surface and
 * tells Cloudflare Pages what runs as a Function.
 *
 * Every built page is told which URL it really lives at and whether it may be
 * indexed, and the set of indexable pages is emitted as `sitemap.xml` and
 * `robots.txt`. All of it is derived from the build output, so adding a page is
 * enough to have it listed.
 *
 * `_routes.json` and `_redirects` are derived from the built Function routes
 * (see `lib/build/routes.ts`): a Function no rule includes fails the build.
 *
 * Every bundled script of every page runs as an ES module, so bundles can't
 * overwrite each other's globals (see `lib/build/scripts.ts`; this belongs
 * upstream in cf-page).
 *
 * The service worker's precache manifest is derived from the built bank
 * pages and written into `/sw.js` (see `lib/build/precache.ts`), last, once
 * the pages are final.
 */
import {
  fingerprint,
  injectManifest,
  shellPathFor,
  toPrecacheManifest,
} from "@lib/build/precache.ts";
import {
  toRedirects,
  toRoutesJson,
  toShellRewrites,
} from "@lib/build/routes.ts";
import { findClassicScripts, toModuleScripts } from "@lib/build/scripts.ts";
import { SERVICE_WORKER } from "@lib/common/precache.ts";
import {
  buildJsonLd,
  buildRobotsTxt,
  buildSitemap,
  canonicalUrl,
  isIndexable,
  langDirFor,
  type LangFiles,
  resolveLangValue,
  toCanonicalPath,
  withHeadTags,
} from "@lib/seo/mod.ts";
import type { PluginFunction } from "@md/cf-page";
import { encodeBase64Url } from "@std/encoding/base64url";

/** The build's virtual file system, as plugins receive it */
type VFS = Parameters<PluginFunction>[0]["vfs"];

/**
 * Makes every built page run its bundled scripts as modules, failing the
 * build if any still runs one as a classic script
 */
const runScriptsAsModules = (vfs: VFS) => {
  const classic: string[] = [];
  for (const vFile of vfs.build.values()) {
    if (vFile.status !== "built" || vFile.outExtension !== "html") continue;
    if (typeof vFile.buildContents !== "string") continue;
    vFile.buildContents = toModuleScripts(vFile.buildContents);
    classic.push(
      ...findClassicScripts(vFile.buildContents).map((script) =>
        `${vFile.outPath}: ${script}`
      ),
    );
  }
  if (classic.length > 0) {
    throw new Error(
      `Bundled scripts must run as modules, or their globals collide: ${
        classic.join(", ")
      }`,
    );
  }
};

/**
 * Writes the precache manifest of the built bank shells into the built
 * service worker, whose own code its build id fingerprints too. A file is fingerprinted by its built contents, or, if
 * copied as is, by the hash cf-page took of it, and read (a web app
 * manifest, for its icons) the same way, or from its source.
 */
const precacheShells = async (vfs: VFS) => {
  const shells = [...vfs.build.values()].flatMap((vFile) => {
    if (vFile.status !== "built" || vFile.outExtension !== "html") return [];
    if (typeof vFile.buildContents !== "string") return [];
    const path = shellPathFor(vFile.outPath);
    return path === null ? [] : [{ path, html: vFile.buildContents }];
  });

  const fingerprintOf = (pathname: string) => {
    const vFile = vfs.build.get(pathname);
    if (!vFile || vFile.status === "deleted") return null;
    return vFile.status === "built" && vFile.buildContents !== undefined
      ? fingerprint(vFile.buildContents)
      : encodeBase64Url(vFile.srcHash);
  };

  const textOf = async (pathname: string) => {
    const vFile = vfs.build.get(pathname);
    if (!vFile || vFile.status === "deleted") return null;
    const contents = vFile.buildContents ?? vFile.srcContents;
    if (contents === undefined) return await Deno.readTextFile(vFile.srcPath);
    return typeof contents === "string"
      ? contents
      : new TextDecoder().decode(contents);
  };

  const worker = vfs.build.get(SERVICE_WORKER.url);
  if (worker?.status !== "built" || worker.buildContents === undefined) {
    throw new Error(`${SERVICE_WORKER.url} wasn't built: nothing to precache`);
  }
  const source = typeof worker.buildContents === "string"
    ? worker.buildContents
    : new TextDecoder().decode(worker.buildContents);

  const manifest = await toPrecacheManifest({
    shells,
    fingerprintOf,
    textOf,
    rewrites: toShellRewrites(),
    worker: source,
  });
  worker.buildContents = injectManifest(source, manifest);
};

/**
 * The head tags that state where a page lives, whether crawlers may keep it,
 * and what it is about.
 *
 * These cannot be written in the templates themselves: the canonical URL is
 * only known once the language variants have been emitted, and the templater
 * does not substitute variables inside a `<script>` element, which is where
 * structured data has to live.
 */
const headTagsFor = (canonicalPath: string, jsonLd: string | null): string => {
  const url = canonicalUrl(canonicalPath);
  const tags = [
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:url" content="${url}">`,
  ];

  // `follow` rather than `nofollow`: these pages are withheld from the index,
  // but the links they carry to public pages are still worth crawling.
  if (!isIndexable(canonicalPath)) {
    tags.push(`<meta name="robots" content="noindex, follow">`);
  }

  if (jsonLd) {
    tags.push(`<script type="application/ld+json">${jsonLd}</script>`);
  }

  return tags.join("");
};

export const after: PluginFunction = async ({ vfs, warnings }) => {
  const indexablePaths: string[] = [];
  const langFiles = vfs.buildUtils.langFiles as LangFiles;

  for (const vFile of vfs.build.values()) {
    if (vFile.outExtension !== "html" || vFile.status !== "built") continue;
    if (typeof vFile.buildContents !== "string") continue;

    const canonicalPath = toCanonicalPath(vFile.outPath, vFile.language);
    if (isIndexable(canonicalPath)) indexablePaths.push(canonicalPath);

    const language = vFile.language ?? "";
    const lang = (key: string) =>
      resolveLangValue(langFiles, langDirFor(canonicalPath), language, key);

    const jsonLd = isIndexable(canonicalPath)
      ? buildJsonLd(canonicalPath, {
        heading: lang("heading"),
        description: lang("description"),
        ogType: lang("og_type"),
        published: lang("published"),
        modified: lang("modified"),
        siteName: lang("pageName"),
      })
      : null;

    const tagged = withHeadTags(
      vFile.buildContents,
      headTagsFor(canonicalPath, jsonLd),
    );
    if (tagged === null) {
      warnings.push(
        `[seo] ${vFile.outPath} has no <title>; left without a canonical URL`,
      );
      continue;
    }

    vFile.buildContents = tagged;
  }

  vfs.addVFile({
    srcPath: "/sitemap.xml",
    outPath: "/sitemap.xml",
    srcExtension: "xml",
    srcHash: new ArrayBuffer(0),
    buildContents: buildSitemap(indexablePaths),
    status: "built",
  });

  vfs.addVFile({
    srcPath: "/robots.txt",
    outPath: "/robots.txt",
    srcExtension: "txt",
    srcHash: new ArrayBuffer(0),
    buildContents: buildRobotsTxt(),
    status: "built",
  });

  vfs.addVFile({
    srcPath: "/_routes.json",
    outPath: "/_routes.json",
    srcExtension: "json",
    srcHash: new ArrayBuffer(0),
    buildContents: JSON.stringify(toRoutesJson(vfs.functions), null, 2) + "\n",
    status: "built",
  });

  vfs.addVFile({
    srcPath: "/_redirects",
    outPath: "/_redirects",
    srcExtension: "",
    srcHash: new ArrayBuffer(0),
    buildContents: toRedirects(),
    status: "built",
  });

  // Last, in this order: the shells' fingerprints must see their final HTML
  runScriptsAsModules(vfs);
  await precacheShells(vfs);
};

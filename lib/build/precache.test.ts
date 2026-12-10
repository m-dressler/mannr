/// <reference lib="deno.ns" />
import { assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import {
  PRECACHE_GLOBAL,
  type PrecacheManifest,
} from "@lib/common/precache.ts";
import {
  extractAssetUrls,
  injectManifest,
  shellPathFor,
  toPrecacheManifest,
} from "./precache.ts";

Deno.test("extractAssetUrls: reads scripts, stylesheets, icons, the manifest and images, as minified", () => {
  const html = `<!doctypehtml><html lang=en><head>` +
    `<link rel="canonical" href="https://mannr.org/bank/">` +
    `<link href="/style.css?v=abc"rel=stylesheet>` +
    `<link href="/logo.svg?v=l1"rel="icon shortcut">` +
    `<link href="/logos/apple-touch-icon.png?v=a1"rel=apple-touch-icon>` +
    `<link href="/manifest.json?v=m1"rel=manifest>` +
    `<script async src="/js/dialog.js?v=d1"></script>` +
    `<script src='/js/toast.js?v=t1' async></script>` +
    `<body><img class=h-8 src="/logo.svg?v=l1"alt><img src=/plain.png>`;

  assertEquals(extractAssetUrls(html), [
    "/style.css?v=abc",
    "/logo.svg?v=l1",
    "/logos/apple-touch-icon.png?v=a1",
    "/manifest.json?v=m1",
    "/js/dialog.js?v=d1",
    "/js/toast.js?v=t1",
    "/plain.png",
  ]);
});

Deno.test("extractAssetUrls: skips other origins, links to pages and empty sources", () => {
  const html = `<img src="https://www.gravatar.com/avatar/?d=mp">` +
    `<img src="//www.gravatar.com/avatar/?d=mp">` +
    `<a href=/bank/me><img src alt></a><img src="">` +
    `<link rel=canonical href=/bank/>` +
    `<link rel="alternate" hreflang="en" href="/en/bank/">` +
    `<script type="application/ld+json">{"url":"/x"}</script>`;

  assertEquals(extractAssetUrls(html), []);
});

Deno.test("extractAssetUrls: ignores markup inside inline scripts and comments", () => {
  const html = `<script>const a = '<img src="/in-script.png">';</script>` +
    `<!-- <img src="/in-comment.png"> -->` +
    `<img data-src="/lazy.png" src="/real.png">`;

  assertEquals(extractAssetUrls(html), ["/real.png"]);
});

Deno.test("extractAssetUrls: lists each URL once", () => {
  assertEquals(
    extractAssetUrls(`<img src=/a.png><img src="/a.png"><img src=/b.png>`),
    ["/a.png", "/b.png"],
  );
});

Deno.test("shellPathFor: built pages under the scope are shells, by path", () => {
  assertEquals(shellPathFor("/bank/index.html"), "/bank/");
  assertEquals(shellPathFor("/bank/me/index.html"), "/bank/me/");
  assertEquals(shellPathFor("/bank/user/index.html"), "/bank/user/");
});

Deno.test("shellPathFor: pages a Function serves, other languages' and other sections' are not", () => {
  assertEquals(shellPathFor("/bank/login/index.html"), null);
  assertEquals(shellPathFor("/bank/login/email-sent/index.html"), null);
  assertEquals(shellPathFor("/en/bank/index.html"), null);
  assertEquals(shellPathFor("/index.html"), null);
  assertEquals(shellPathFor("/bankrupt/index.html"), null);
});

/** Fingerprints of the assets in the tests' shells */
const FINGERPRINTS: Record<string, string> = {
  "/style.css": "css-1",
  "/logo.svg": "logo-1",
};

const SHELLS = [
  { path: "/bank/user/", html: `<link href="/style.css?v=1" rel=stylesheet>` },
  {
    path: "/bank/",
    html:
      `<link href="/style.css?v=1" rel=stylesheet><img src="/logo.svg?v=2">`,
  },
];
const REWRITES = [{ pattern: "^/bank/users/[^/]+/?$", shell: "/bank/user/" }];

/** The built worker's code, before the manifest is written into it */
const WORKER = `self.addEventListener("fetch",()=>{});`;

const manifestOf = (
  shells = SHELLS,
  fingerprints: Record<string, string> = FINGERPRINTS,
  worker = WORKER,
  texts: Record<string, string> = {},
) =>
  toPrecacheManifest({
    shells,
    fingerprintOf: (pathname) => fingerprints[pathname] ?? null,
    textOf: (pathname) => texts[pathname] ?? null,
    rewrites: REWRITES,
    worker,
  });

Deno.test("toPrecacheManifest: lists the shells and every asset they reference, sorted", async () => {
  const { shells, assets, rewrites } = await manifestOf();

  assertEquals(shells, ["/bank/", "/bank/user/"]);
  assertEquals(assets, ["/logo.svg?v=2", "/style.css?v=1"]);
  assertEquals(rewrites, REWRITES);
});

Deno.test("toPrecacheManifest: the build id is the same for the same files", async () => {
  const { buildId } = await manifestOf();
  assertEquals((await manifestOf([...SHELLS].reverse())).buildId, buildId);
  assertEquals(buildId.length, 16);
});

Deno.test("toPrecacheManifest: the build id changes with any precached file", async () => {
  const { buildId } = await manifestOf();

  const changedShell = [SHELLS[0], {
    ...SHELLS[1],
    html: SHELLS[1].html + " ",
  }];
  assertNotEquals((await manifestOf(changedShell)).buildId, buildId);

  // An asset whose contents changed under the same URL
  const changedAsset = { ...FINGERPRINTS, "/style.css": "css-2" };
  assertNotEquals((await manifestOf(SHELLS, changedAsset)).buildId, buildId);
});

Deno.test("toPrecacheManifest: the build id changes with the worker's own code", async () => {
  // A new worker with the old id would fill, or on failing delete, the
  // cache the old worker serves from
  const { buildId } = await manifestOf();
  assertNotEquals(
    (await manifestOf(SHELLS, FINGERPRINTS, WORKER + "//")).buildId,
    buildId,
  );
});

Deno.test("toPrecacheManifest: an asset the build lacks fails the build, naming it", async () => {
  await assertRejects(
    () => manifestOf(SHELLS, { "/style.css": "css-1" }),
    Error,
    "/logo.svg?v=2",
  );
});

Deno.test("toPrecacheManifest: a rewrite to a shell that isn't precached fails the build", async () => {
  await assertRejects(
    () => manifestOf([SHELLS[1]]),
    Error,
    "/bank/user/",
  );
});

/** A shell linking a web app manifest, whose icons browsers fetch on reading it */
const APP_SHELLS = [
  SHELLS[0],
  { path: "/bank/", html: `<link href="/manifest.json?v=m1"rel=manifest>` },
];
const APP_MANIFEST = JSON.stringify({
  icons: [
    { src: "/logos/logo_192.png", sizes: "192x192" },
    { src: "/logos/logo_512.png", sizes: "512x512" },
    { src: "https://cdn.example/logo.png", sizes: "1024x1024" },
    { sizes: "64x64" },
  ],
});

Deno.test("toPrecacheManifest: precaches the icons a linked web app manifest lists", async () => {
  // Browsers fetch them on reading the manifest, offline too
  const { assets } = await manifestOf(
    APP_SHELLS,
    {
      ...FINGERPRINTS,
      "/manifest.json": "manifest-1",
      "/logos/logo_192.png": "icon-192",
      "/logos/logo_512.png": "icon-512",
    },
    WORKER,
    { "/manifest.json": APP_MANIFEST },
  );

  assertEquals(assets, [
    "/logos/logo_192.png",
    "/logos/logo_512.png",
    "/manifest.json?v=m1",
    "/style.css?v=1",
  ]);
});

Deno.test("toPrecacheManifest: a manifest icon the build lacks fails the build, naming it", async () => {
  await assertRejects(
    () =>
      manifestOf(
        APP_SHELLS,
        {
          ...FINGERPRINTS,
          "/manifest.json": "manifest-1",
          "/logos/logo_192.png": "icon-192",
        },
        WORKER,
        { "/manifest.json": APP_MANIFEST },
      ),
    Error,
    "/logos/logo_512.png",
  );
});

Deno.test("injectManifest: defines the manifest ahead of the worker's code", () => {
  const manifest: PrecacheManifest = {
    buildId: "id",
    shells: ["/bank/"],
    assets: [],
    rewrites: [],
  };
  const injected = injectManifest(
    "self.addEventListener('x',()=>{});",
    manifest,
  );

  const scope: Record<string, unknown> = {};
  new Function(
    "self",
    injected.replace("self.addEventListener('x',()=>{});", ""),
  )(scope);
  assertEquals(scope[PRECACHE_GLOBAL], manifest);
  assertEquals(injected.endsWith("self.addEventListener('x',()=>{});"), true);
});

/**
 * @module lib/build/scripts.ts
 * @description Every bundled script of a built page runs as an ES module.
 *
 * cf-page inlines page scripts as classic `<script>`s and loads `/js/*.js`
 * as classic scripts, so the top-level names of their minified bundles all
 * land in one global scope, where they overwrite each other: `/js/toast.js`
 * reassigning the store's `pageViewerKey` sent pages into a reload loop.
 * As modules each bundle keeps its own scope. Modules also run once the
 * document is parsed, like `defer` (or as soon as loaded, if `async`),
 * which the scripts already wait for through `onDomReady`.
 *
 * This belongs upstream in cf-page; `+plugin.ts` applies it to every built
 * page until then, and fails the build if a page still runs bundled code
 * as a classic script.
 */
import { attributeValue, ROOT_RELATIVE, withoutAttribute } from "./html.ts";

/** A script element: its opening tag's attributes, and its code */
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** `type`s that make a script classic JavaScript; any other is data or a module */
const CLASSIC_TYPES = new Set([
  "",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
]);

/**
 * Whether a script with `attributes` and `code` is bundled code run as a
 * classic script: classic JavaScript, inline with code or loaded from this
 * origin. Other origins' scripts are theirs, not bundles of this build.
 */
const isClassicBundle = (attributes: string, code: string): boolean => {
  const type = (attributeValue(attributes, "type") ?? "").trim().toLowerCase();
  if (!CLASSIC_TYPES.has(type)) return false;
  const src = attributeValue(attributes, "src");
  return src === null ? code.trim() !== "" : ROOT_RELATIVE.test(src);
};

/**
 * `html` with every bundled script run as a module (see
 * {@link isClassicBundle}); data blocks like JSON-LD, other origins' scripts
 * and empty scripts are left as they are
 */
export const toModuleScripts = (html: string): string =>
  html.replace(
    SCRIPT,
    (element, attributes: string, code: string) =>
      isClassicBundle(attributes, code)
        ? `<script type=module${
          withoutAttribute(attributes, "type")
        }>${code}</script>`
        : element,
  );

/**
 * The bundled scripts `html` still runs as classic scripts: their `src`,
 * or the start of their code if inline. A build check: none may remain.
 */
export const findClassicScripts = (html: string): string[] =>
  [...html.matchAll(SCRIPT)]
    .filter(([, attributes, code]) => isClassicBundle(attributes, code))
    .map(([, attributes, code]) =>
      attributeValue(attributes, "src") ??
        `inline <script>${code.trim().slice(0, 40)}`
    );

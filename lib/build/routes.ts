/**
 * @module lib/build/routes.ts
 * @description Which requests Cloudflare Pages hands to Functions.
 *
 * Pages invokes Functions only for the paths `_routes.json` includes and
 * serves every other path as a static asset, for free and without the `/bank`
 * middleware. Bank pages render from the viewer's synced copy, so only the
 * API and logging in and out need Functions. The file is derived from the
 * built Function routes, and a Function no rule includes fails the build
 * rather than silently never running.
 *
 * Function routes are written as cf-page finds them: the `+fn.ts`'s
 * directory under `src`, `[param]` naming a path segment.
 *
 * @see https://developers.cloudflare.com/pages/functions/routing/#create-a-_routesjson-file
 */

/**
 * The `_routes.json` rules a Function route must fall under: the bank API,
 * logging in and logging out. `*` matches any run of characters, slashes
 * included. `/bank/login` and `/bank/login/` are distinct paths, and the
 * login page posts to the latter, so both are included.
 */
export const FUNCTION_RULES: readonly string[] = [
  "/bank/api/*",
  "/bank/login",
  "/bank/login/*",
  "/bank/logout",
];

/**
 * Pages served as one static shell for every path of a Function route, read
 * by their script from the URL: the Function route mapped to the shell's
 * path. In production `_redirects` rewrites the route to the shell (see
 * {@link toRedirects}), so its Function must stay out of `_routes.json`:
 * Pages never applies `_redirects` to a request a Function serves. cf-page's
 * dev server ignores both files, so there the Function serves the shell.
 */
export const STATIC_SHELLS: Readonly<Record<string, string>> = {
  "/bank/users/[userId]": "/bank/user/",
};

/** The contents of `_routes.json` */
export type RoutesJson = { version: 1; include: string[]; exclude: string[] };

/** Cloudflare's cap on the rules of `_routes.json`, `include` and `exclude` together */
const MAX_RULES = 100;
/** Cloudflare's cap on the length of one rule */
const MAX_RULE_LENGTH = 100;

/** A `[param]` or `[[catchall]]` segment of a Function route */
const PARAM_SEGMENT = /\[\[?([^\]]+)\]\]?/g;

/**
 * Whether `rule` includes every path Function route `route` serves: matching
 * the route with each parameter written as `*`, which only a wildcard
 * matches.
 */
const includes = (rule: string, route: string): boolean => {
  const pattern = rule.split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`).test(route.replace(PARAM_SEGMENT, "*"));
};

/**
 * Whether a request to `path` runs a Function in production: whether any of
 * `rules` includes it
 */
export const isServedByFunction = (
  path: string,
  rules: readonly string[] = FUNCTION_RULES,
): boolean => rules.some((rule) => includes(rule, path));

/** Throws unless `rules` meet Cloudflare's limits on `_routes.json` */
const assertValidRules = (rules: readonly string[]) => {
  if (rules.length === 0) {
    throw new Error("_routes.json must include at least one rule");
  }
  if (rules.length > MAX_RULES) {
    throw new Error(
      `_routes.json allows at most ${MAX_RULES} rules, got ${rules.length}`,
    );
  }
  for (const rule of rules) {
    if (!rule.startsWith("/")) {
      throw new Error(`_routes.json rules must start with /, got "${rule}"`);
    }
    if (rule.length > MAX_RULE_LENGTH) {
      throw new Error(
        `_routes.json rules are at most ${MAX_RULE_LENGTH} characters, got "${rule}"`,
      );
    }
  }
};

/**
 * The `_routes.json` for the built Function routes `functionRoutes`:
 * including `rules`, excluding nothing else (Pages serves what no rule
 * includes as static assets). Throws, failing the build, if a Function falls
 * under no rule and isn't one of `shells`, if a rule includes a shell's
 * Function, or if the rules break Cloudflare's limits.
 */
export const toRoutesJson = (
  functionRoutes: Iterable<string>,
  { rules = FUNCTION_RULES, shells = STATIC_SHELLS }: {
    rules?: readonly string[];
    shells?: Readonly<Record<string, string>>;
  } = {},
): RoutesJson => {
  assertValidRules(rules);
  const routes = [...functionRoutes];

  const stray = routes.filter((route) =>
    !(route in shells) && !rules.some((rule) => includes(rule, route))
  );
  if (stray.length > 0) {
    throw new Error(
      `Functions outside every _routes.json rule would never run in production: ${
        stray.join(", ")
      }. Move them under one of ${
        rules.join(", ")
      } (lib/build/routes.ts), or list a dev-only shell in STATIC_SHELLS.`,
    );
  }

  const includedShells = routes.filter((route) =>
    route in shells && rules.some((rule) => includes(rule, route))
  );
  if (includedShells.length > 0) {
    throw new Error(
      `Static shells' Functions must stay out of _routes.json, or _redirects never reaches them: ${
        includedShells.join(", ")
      }`,
    );
  }

  return { version: 1, include: [...rules], exclude: [] };
};

/**
 * The `_redirects` rewriting each of `shells`' routes to its shell, with
 * and without a trailing slash: a `200` proxies, keeping the URL its script
 * reads. Each `[param]` becomes a `:param` placeholder, which matches one
 * path segment.
 */
export const toRedirects = (
  shells: Readonly<Record<string, string>> = STATIC_SHELLS,
): string =>
  Object.entries(shells)
    .flatMap(([route, shell]) => {
      const from = route.replace(PARAM_SEGMENT, ":$1");
      return [`${from} ${shell} 200`, `${from}/ ${shell} 200`];
    })
    .map((line) => line + "\n")
    .join("");

/**
 * How the service worker finds the shell of a path it has no shell for
 * (see `PrecacheManifest` in `lib/common/precache.ts`): each of `shells`'
 * routes as a regular expression source over the pathname, matching what
 * {@link toRedirects} rewrites. Each `[param]` matches one path segment;
 * the trailing slash is optional.
 */
export const toShellRewrites = (
  shells: Readonly<Record<string, string>> = STATIC_SHELLS,
): { pattern: string; shell: string }[] =>
  Object.entries(shells).map(([route, shell]) => {
    const pattern = route.split(PARAM_SEGMENT)
      // Splitting on a pattern with a group keeps the parameters' names at
      // odd indices; the literal parts between them sit at even ones
      .map((part, i) =>
        i % 2 === 1 ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      )
      .join("");
    return { pattern: `^${pattern}/?$`, shell };
  });

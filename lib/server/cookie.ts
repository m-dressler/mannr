import { VIEWER_COOKIE } from "../common/viewerCookie.ts";

export { parseCookie } from "../common/cookie.ts";

export const createCookie = (name: string, value: string, config?: {
  HttpOnly?: boolean;
  Secure?: boolean;
  Path?: string;
  SameSite?: "Strict" | "Lax" | "None";
  ["Max-Age"]?: number;
  Domain?: string;
}): string =>
  [
    `${name}=${value}`,
    ...Object.entries(config || {})
      .filter(([_, v]) => v != null && v !== false)
      .map(([k, v]) => v === true ? k : `${k}=${v}`),
  ].join("; ");

/**
 * The `Domain` of the bank's cookies when answering `hostname`: the whole
 * site in production, host-only on localhost, where browsers reject it.
 */
const toCookieDomain = (hostname: string): string | undefined =>
  hostname === "localhost" ? undefined : "mannr.org";

/**
 * Builds the `Set-Cookie` value for the `session` cookie. An empty `value` with
 * a `maxAge` of `0` clears it; clearing only works with the same `Path` and
 * `Domain` the cookie was set with, which is why both go through here.
 *
 * `SameSite=Lax` rather than `Strict`: a magic link is opened from a mail
 * client, so the navigation is cross-site, and a `Strict` cookie is withheld
 * for the redirect that follows it — landing a freshly logged-in user back on
 * the login page. `Lax` still withholds the cookie from cross-site requests
 * that aren't top-level `GET` navigations, so state-changing endpoints must
 * never be reachable via `GET`.
 */
export const createSessionCookie = (
  value: string,
  { maxAge, hostname }: {
    /** Lifetime in seconds */
    maxAge: number;
    /** Hostname of the request the cookie is answered to */
    hostname: string;
  },
): string =>
  createCookie("session", value, {
    HttpOnly: true,
    Secure: true,
    Path: "/",
    SameSite: "Lax",
    "Max-Age": maxAge,
    Domain: toCookieDomain(hostname),
  });

/**
 * Builds the `Set-Cookie` value for the {@link VIEWER_COOKIE}, the readable
 * twin of the `session` cookie naming whose session it is. Same scope and
 * lifetime rules as {@link createSessionCookie}, but not `HttpOnly`: pages
 * read it to tell whose profile they may show from cache. It carries no
 * secret, so reading or forging it grants nothing.
 */
export const createViewerCookie = (
  value: string,
  { maxAge, hostname }: {
    /** Lifetime in seconds */
    maxAge: number;
    /** Hostname of the request the cookie is answered to */
    hostname: string;
  },
): string =>
  createCookie(VIEWER_COOKIE, value, {
    Secure: true,
    Path: "/",
    SameSite: "Lax",
    "Max-Age": maxAge,
    Domain: toCookieDomain(hostname),
  });

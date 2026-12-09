import {
  createSessionCookie,
  createViewerCookie,
  parseCookie,
} from "./cookie.ts";
import {
  createToken,
  SESSION_TOKEN_AGE_DAYS,
  type TokenPayload,
} from "./token.ts";

/**
 * How old, in seconds, a session token gets before the middleware swaps it
 * for a fresh one. Renewing on use makes the session slide: it only expires
 * after {@link SESSION_TOKEN_AGE_DAYS} days without a visit. Renewing daily
 * rather than on every request keeps `Set-Cookie` off most responses.
 */
export const SESSION_RENEW_AFTER_SECONDS = 24 * 3600;

/**
 * Whether a session issued at `iat` (epoch seconds, as in a JWT) is old
 * enough at `now` (epoch ms) to be renewed.
 */
export const isSessionDueForRenewal = (iat: number, now: number): boolean =>
  now / 1000 - iat >= SESSION_RENEW_AFTER_SECONDS;

/**
 * Whether a token minted at `tokenVersion` was voided by the user logging
 * out everywhere, which bumped their `session_version` to `liveVersion`.
 * Comparing versions rather than times means a renewal that read the user
 * before the logout stays revoked however late it's signed. Tokens from
 * before versions existed carry none and count as version 0, so they
 * survive the deploy but not the next logout everywhere.
 */
export const isSessionRevoked = (
  tokenVersion: number | undefined,
  liveVersion: number,
): boolean => (tokenVersion ?? 0) !== liveVersion;

/** Lifetime of a session token and its cookie, in seconds */
const SESSION_LIFETIME_SECONDS = SESSION_TOKEN_AGE_DAYS * 24 * 3600;

/**
 * The `Set-Cookie` values that set or clear a session: the HttpOnly
 * `session` cookie, then the readable viewer hint
 * (`VIEWER_COOKIE`). They always travel together, so they can't drift apart.
 */
export type SessionCookies = readonly [session: string, viewer: string];

/**
 * The viewer hint for a session of `userId` at `sessionVersion`. Logging out
 * everywhere changes it, as does another user logging in on the device.
 */
export const toViewerKey = (userId: number, sessionVersion: number): string =>
  `${userId}.${sessionVersion}`;

/**
 * Signs a session token issued at `now` (epoch ms) and returns the
 * `Set-Cookie` values carrying it and naming its viewer. The token's expiry
 * and both cookies' lifetime come from the same number here, so they can't
 * drift apart between logging in and renewing.
 */
export const createSession = async (
  appSecret: string,
  payload: TokenPayload,
  hostname: string,
  now: number,
): Promise<SessionCookies> => [
  createSessionCookie(
    await createToken(appSecret, SESSION_LIFETIME_SECONDS, payload, now),
    { maxAge: SESSION_LIFETIME_SECONDS, hostname },
  ),
  createViewerCookie(
    toViewerKey(payload.userId, payload.sessionVersion),
    { maxAge: SESSION_LIFETIME_SECONDS, hostname },
  ),
];

/** The `Set-Cookie` values that end the session on this device */
export const clearSession = (hostname: string): SessionCookies => [
  createSessionCookie("", { maxAge: 0, hostname }),
  createViewerCookie("", { maxAge: 0, hostname }),
];

/**
 * Returns a copy of `response` that also sets `setCookies`, from
 * {@link createSession}. If the handler already set or cleared the session
 * itself (e.g. logging out), its cookies win and `response` is returned
 * unchanged.
 */
export const withSessionCookies = (
  response: Response,
  setCookies: SessionCookies,
): Response => {
  const setsSession = response.headers.getSetCookie()
    .some((cookie) => "session" in parseCookie(cookie.split(";")[0]));
  if (setsSession) return response;

  // Copying makes the headers mutable; redirects and asset fetches aren't
  const renewed = new Response(response.body, response);
  setCookies.forEach((cookie) => renewed.headers.append("Set-Cookie", cookie));
  return renewed;
};

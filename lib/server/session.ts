import { createSessionCookie, parseCookie } from "./cookie.ts";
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
 * Signs a session token issued at `now` (epoch ms) and returns the
 * `Set-Cookie` value carrying it. The token's expiry and the cookie's
 * lifetime come from the same number here, so they can't drift apart
 * between logging in and renewing.
 */
export const createSession = async (
  appSecret: string,
  payload: TokenPayload,
  hostname: string,
  now: number,
): Promise<string> =>
  createSessionCookie(
    await createToken(appSecret, SESSION_LIFETIME_SECONDS, payload, now),
    { maxAge: SESSION_LIFETIME_SECONDS, hostname },
  );

/**
 * Returns a copy of `response` that also sets `setCookie`, a session cookie
 * from {@link createSession}. If the handler already set or cleared the
 * session itself (e.g. logging out), its cookie wins and `response` is
 * returned unchanged.
 */
export const withSessionCookie = (
  response: Response,
  setCookie: string,
): Response => {
  const setsSession = response.headers.getSetCookie()
    .some((cookie) => "session" in parseCookie(cookie.split(";")[0]));
  if (setsSession) return response;

  // Copying makes the headers mutable; redirects and asset fetches aren't
  const renewed = new Response(response.body, response);
  renewed.headers.append("Set-Cookie", setCookie);
  return renewed;
};

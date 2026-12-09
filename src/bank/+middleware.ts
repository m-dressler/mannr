import { VIEWER_COOKIE } from "@lib/common/viewerCookie.ts";
import { advanceStreak } from "@lib/common/streak.ts";
import { parseCookie } from "@lib/server/cookie.ts";
import {
  clearSession,
  createSession,
  isSessionDueForRenewal,
  isSessionRevoked,
  toViewerKey,
  withSessionCookies,
} from "@lib/server/session.ts";
import { recordStreakVisit } from "@lib/server/streak.ts";
import { SYNC_VERSION_SQL } from "@lib/server/sync/cursor.ts";
import { verifyToken } from "@lib/server/token.ts";
import type { Visit } from "./+types.ts";

/**
 * Whether a request to `pathname` acts for a viewer, and so needs their live
 * session: the API's and logging out. Everything else under `/bank` is open
 * to anyone: logging in, and the pages, which are static and check the
 * session client-side (`lib/client/bankStore.ts`). In production only the
 * API and logging in and out run Functions at all (`lib/build/routes.ts`);
 * passing pages through makes cf-page's dev server, which runs the
 * middleware for every path, behave alike.
 */
const needsSession = (pathname: string): boolean =>
  pathname.startsWith("/bank/api/") || /^\/bank\/logout\/?$/.test(pathname);

export const onRequest: PagesFunction<Env> = async ({
  next,
  request,
  env,
  data,
}) => {
  const url = new URL(request.url);
  if (!needsSession(url.pathname)) return next();

  const isApiRequest = url.pathname.startsWith("/bank/api/");
  /**
   * Turns away a request without a live session: the API answers `401` for
   * its scripts to act on, logging out redirects to login. `clear` drops
   * the session cookies along with it.
   */
  const loggedOut = (clear: boolean): Response => {
    const cookies = clear
      ? clearSession(url.hostname).map((c): [string, string] => [
        "Set-Cookie",
        c,
      ])
      : [];
    return isApiRequest
      ? Response.json({ loggedOut: true }, { status: 401, headers: cookies })
      : new Response(null, {
        status: 302,
        headers: [...cookies, ["Location", "/bank/login"]],
      });
  };

  const { session: token, [VIEWER_COOKIE]: viewerKey } = parseCookie(
    request.headers.get("Cookie") || "",
  );
  if (!token) return loggedOut(false);

  const verifyResult = await verifyToken(token, env.APP_SECRET);
  // Clear invalid session cookie and send to login
  if (verifyResult instanceof Error) return loggedOut(true);

  // Tokens always carry `iat`; one without counts as ancient and is renewed
  // at once
  const issuedAt = verifyResult.payload.iat ?? 0;

  // The JWT carries the roles snapshot from sign-in time. Re-read from DB so
  // promotion/demotion/ban takes effect on the next request instead of
  // requiring the user to re-login. The global sync version comes along, so
  // answering an unchanged sync costs no query of its own
  const live = await env.DB.prepare(
    `SELECT roles, banned_at, streak_days, streak_at, session_version,
            (${SYNC_VERSION_SQL}) AS sync_version
       FROM users WHERE id = ?`,
  ).bind(verifyResult.payload.userId).first<{
    roles: number;
    banned_at: number | null;
    streak_days: number;
    streak_at: number | null;
    session_version: number;
    sync_version: number;
  }>();

  if (
    !live ||
    isSessionRevoked(verifyResult.payload.sessionVersion, live.session_version)
  ) {
    // Account vanished or logged out everywhere — drop the session and
    // send back to login
    return loggedOut(true);
  }

  if (live.banned_at !== null) {
    // Scripts learn why they get no data, and show the banned page
    return isApiRequest
      ? Response.json({ banned: true }, { status: 403 })
      : new Response(null, {
        status: 303,
        headers: { Location: "/bank/banned/" },
      });
  }

  const now = Date.now();
  const streak = { days: live.streak_days, at: live.streak_at };

  // A failed streak write must never lock anyone out of the bank. A payout
  // reaches the viewer as an event of the sync it is answered with
  const streakReward = await recordStreakVisit(
    env.DB,
    verifyResult.payload.userId,
    streak,
    now,
  ).catch((error) => {
    console.error("Couldn't record login streak", error);
    return 0;
  });

  // Pass the fresh roles (and JWT defaults) downstream, and the live session
  // version, which tokens from before versions existed lack
  data.token = {
    ...verifyResult.payload,
    roles: live.roles,
    sessionVersion: live.session_version,
  };
  data.visit = {
    // A visit that advances the streak writes it (and any payout), moving
    // the global version past the one read with it
    syncVersion: advanceStreak(streak, now) === null ? live.sync_version : null,
    streakReward,
  } satisfies Visit;

  // Slide the session forward so it only expires after a long absence. A
  // missing or foreign viewer hint (e.g. a session from before the hint
  // existed) is renewed too: pages would take its viewer for logged out
  const response = isSessionDueForRenewal(issuedAt, now) ||
      viewerKey !==
        toViewerKey(verifyResult.payload.userId, live.session_version)
    ? withSessionCookies(
      await next(),
      await createSession(
        env.APP_SECRET,
        {
          email: verifyResult.payload.email,
          userId: verifyResult.payload.userId,
          roles: live.roles,
          sessionVersion: live.session_version,
        },
        url.hostname,
        now,
      ),
    )
    : await next();
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    return response;
  }
  // Balances change with every transaction, but browsers replay cached
  // fetches without revalidating on back/forward navigation. A handler may
  // say how to cache its JSON itself
  if (response.headers.has("Cache-Control")) return response;
  const uncached = new Response(response.body, response);
  uncached.headers.set("Cache-Control", "no-store");
  return uncached;
};

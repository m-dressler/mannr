import { parseCookie } from "./cookie.ts";
import { advanceStreak } from "./streak.ts";

/**
 * Name of the readable cookie that names who the session belongs to, as
 * `<userId>.<sessionVersion>`. The server sets and clears it together with
 * the HttpOnly `session` cookie, so scripts can tell whose session is live
 * without seeing the session itself.
 */
export const VIEWER_COOKIE = "bank_viewer";

/** `localStorage` key of the cached profile, bound to a viewer */
export const PROFILE_CACHE_KEY = "MANNR:user-info:v2";

/**
 * `localStorage` key of the profile cached before it was bound to a viewer.
 * It may hold someone else's profile, so it is only ever deleted.
 */
export const LEGACY_PROFILE_CACHE_KEY = "MANNR:user-info";

/** How long a cached profile is shown before it is fetched anew, in ms */
export const PROFILE_CACHE_TTL_MS = 15 * 3600_000;

/** The streak fields of a profile, which decide whether it is outdated */
type StreakFields = { streak_days: number; streak_at: number | null };

/**
 * A cached profile and the {@link VIEWER_COOKIE} value it was fetched under.
 * `updatedAt` is epoch ms.
 */
export type ProfileCacheEntry<T> = {
  viewerKey: string;
  updatedAt: number;
  userInfo: T;
};

/**
 * What to do with a cached profile: show it, fetch a fresh one (discarding
 * the cached one), or leave for the login page because the session is gone.
 */
export type ProfileCacheDecision<T> =
  | { action: "use"; userInfo: T }
  | { action: "refetch" }
  | { action: "logged-out" };

/**
 * The value of the {@link VIEWER_COOKIE} in `cookies` (as in
 * `document.cookie`), or `null` if it is missing or emptied.
 */
export const readViewerKey = (cookies: string): string | null =>
  parseCookie(cookies)[VIEWER_COOKIE] || null;

/**
 * The id of the user a viewer hint (`<userId>.<sessionVersion>`) names, or
 * `null` if `viewerKey` isn't shaped like one
 */
export const viewerUserId = (viewerKey: string): number | null => {
  const match = viewerKey.match(/^(\d+)\.\d+$/);
  return match ? Number(match[1]) : null;
};

/**
 * Whether to show `cached` to the viewer named by `viewerKey` at `now`
 * (epoch ms). Only the viewer's own profile is ever shown, and only while
 * younger than {@link PROFILE_CACHE_TTL_MS} and before the server would have
 * advanced its streak (the middleware does that on the first visit a day
 * after the last counted one).
 */
export const decideProfileCache = <T extends StreakFields>(
  viewerKey: string | null,
  cached: ProfileCacheEntry<T> | null,
  now: number,
): ProfileCacheDecision<T> => {
  if (viewerKey === null) return { action: "logged-out" };
  if (
    !cached || cached.viewerKey !== viewerKey ||
    cached.updatedAt + PROFILE_CACHE_TTL_MS < now
  ) return { action: "refetch" };

  const { streak_days: days, streak_at: at } = cached.userInfo;
  if (advanceStreak({ days, at }, now) !== null) return { action: "refetch" };
  return { action: "use", userInfo: cached.userInfo };
};

/**
 * The entry stored under {@link PROFILE_CACHE_KEY}, or `null` if `raw` is
 * missing or isn't one. `userInfo` is taken as stored: only this module's
 * caller writes it.
 */
export const parseProfileCacheEntry = <T>(
  raw: string | null,
): ProfileCacheEntry<T> | null => {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" && parsed !== null &&
      "viewerKey" in parsed && typeof parsed.viewerKey === "string" &&
      "updatedAt" in parsed && typeof parsed.updatedAt === "number" &&
      "userInfo" in parsed && typeof parsed.userInfo === "object" &&
      parsed.userInfo !== null
    ) {
      return {
        viewerKey: parsed.viewerKey,
        updatedAt: parsed.updatedAt,
        userInfo: parsed.userInfo as T,
      };
    }
  } catch {
    // Unparsable, e.g. written by hand: treated like nothing cached
  }
  return null;
};

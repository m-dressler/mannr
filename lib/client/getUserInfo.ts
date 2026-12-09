import {
  decideProfileCache,
  LEGACY_PROFILE_CACHE_KEY,
  parseProfileCacheEntry,
  PROFILE_CACHE_KEY,
  type ProfileCacheEntry,
  readViewerKey,
  viewerUserId,
} from "@lib/common/profileCache.ts";
import type { UserInfo } from "@lib/server/viewer.ts";

/**
 * The viewer hint this page was rendered under. Pressing Back after logging
 * out restores a page from the back/forward cache without running scripts,
 * still showing the previous viewer's profile; a different (or no) hint by
 * then means the page must be fetched anew.
 */
const renderedViewerKey = readViewerKey(document.cookie);
addEventListener("pageshow", (event) => {
  if (event.persisted && readViewerKey(document.cookie) !== renderedViewerKey) {
    location.reload();
  }
});

/**
 * The logged-in user's profile, from cache if it is theirs and fresh (see
 * {@link decideProfileCache}), else from `/bank/me`. Without a live session
 * it drops the cache, heads for the login page and rejects.
 */
export const getUserInfo = async (): Promise<UserInfo> => {
  // Cached before profiles were bound to a viewer, so possibly someone else's
  localStorage.removeItem(LEGACY_PROFILE_CACHE_KEY);

  const viewerKey = readViewerKey(document.cookie);
  const decision = decideProfileCache(
    viewerKey,
    parseProfileCacheEntry<UserInfo>(localStorage.getItem(PROFILE_CACHE_KEY)),
    Date.now(),
  );
  if (decision.action === "use") return decision.userInfo;

  localStorage.removeItem(PROFILE_CACHE_KEY);
  if (viewerKey === null) {
    location.assign("/bank/login");
    throw new Error("Logged out: no viewer hint cookie");
  }

  const response = await fetch("/bank/me", {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error("Couldn't retrieve user info", { cause: response });
  }

  const userInfo = await response.json<UserInfo>();
  // The session changed hands mid-fetch: show it, but never cache it as theirs
  if (userInfo.userId !== viewerUserId(viewerKey)) return userInfo;

  const entry: ProfileCacheEntry<UserInfo> = {
    viewerKey,
    updatedAt: Date.now(),
    userInfo,
  };
  localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(entry));
  return userInfo;
};

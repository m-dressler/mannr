/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import {
  decideProfileCache,
  parseProfileCacheEntry,
  PROFILE_CACHE_TTL_MS,
  type ProfileCacheEntry,
  readViewerKey,
  viewerUserId,
} from "./profileCache.ts";

/** A fixed instant, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3600_000;
const VIEWER = "2.3";

/** A cached profile whose streak was counted an hour before {@link NOW} */
const USER_INFO = { userId: 2, streak_days: 4, streak_at: NOW - HOUR };

const entry = (
  overrides: Partial<ProfileCacheEntry<typeof USER_INFO>> = {},
): ProfileCacheEntry<typeof USER_INFO> => ({
  viewerKey: VIEWER,
  updatedAt: NOW - HOUR,
  userInfo: USER_INFO,
  ...overrides,
});

Deno.test("readViewerKey: finds the viewer hint among other cookies", () => {
  assertEquals(readViewerKey("theme=dark; bank_viewer=2.3; x=y"), "2.3");
});

Deno.test("readViewerKey: no viewer hint means no key", () => {
  assertEquals(readViewerKey(""), null);
  assertEquals(readViewerKey("theme=dark"), null);
  // A cookie whose name merely ends the same isn't it
  assertEquals(readViewerKey("not_bank_viewer=2.3"), null);
});

Deno.test("readViewerKey: an emptied viewer hint counts as none", () => {
  assertEquals(readViewerKey("bank_viewer="), null);
});

Deno.test("readViewerKey: tolerates cookies without a value", () => {
  assertEquals(readViewerKey("flag; bank_viewer=2.3"), "2.3");
});

Deno.test("readViewerKey: a hint that isn't valid percent-encoding is read raw", () => {
  assertEquals(readViewerKey("bank_viewer=%E0%A4%A"), "%E0%A4%A");
});

Deno.test("readViewerKey: never throws on malformed cookies", () => {
  assertEquals(readViewerKey("=; ;;%; bank_viewer=2.3; x=%"), "2.3");
});

Deno.test("decideProfileCache: without a viewer hint the session is gone", () => {
  assertEquals(decideProfileCache(null, entry(), NOW), {
    action: "logged-out",
  });
  assertEquals(decideProfileCache(null, null, NOW), { action: "logged-out" });
});

Deno.test("decideProfileCache: the viewer's own fresh profile is used", () => {
  assertEquals(decideProfileCache(VIEWER, entry(), NOW), {
    action: "use",
    userInfo: USER_INFO,
  });
});

Deno.test("decideProfileCache: another viewer's profile is never shown", () => {
  // e.g. the next person logging in on a shared device
  assertEquals(decideProfileCache("5.0", entry(), NOW), { action: "refetch" });
});

Deno.test("decideProfileCache: the same user after logging out everywhere refetches", () => {
  assertEquals(decideProfileCache("2.4", entry(), NOW), { action: "refetch" });
});

Deno.test("decideProfileCache: nothing cached means fetching", () => {
  assertEquals(decideProfileCache(VIEWER, null, NOW), { action: "refetch" });
});

Deno.test("decideProfileCache: a profile is used up to 15 hours old, then refetched", () => {
  const cachedAt = NOW - PROFILE_CACHE_TTL_MS;
  // Its streak was counted when it was cached, so only age decides
  const aged = entry({
    updatedAt: cachedAt,
    userInfo: { ...USER_INFO, streak_at: cachedAt },
  });

  assertEquals(decideProfileCache(VIEWER, aged, NOW).action, "use");
  assertEquals(decideProfileCache(VIEWER, aged, NOW + 1).action, "refetch");
});

Deno.test("decideProfileCache: a profile whose streak has since advanced is refetched", () => {
  // Counted 24h ago: this visit extends the streak on the server
  const stale = entry({
    userInfo: { ...USER_INFO, streak_at: NOW - 24 * HOUR },
  });

  assertEquals(decideProfileCache(VIEWER, stale, NOW), { action: "refetch" });
});

Deno.test("parseProfileCacheEntry: reads back a stored entry", () => {
  assertEquals(parseProfileCacheEntry(JSON.stringify(entry())), entry());
});

Deno.test("parseProfileCacheEntry: nothing, junk or an unbound entry is no entry", () => {
  assertEquals(parseProfileCacheEntry(null), null);
  assertEquals(parseProfileCacheEntry("{not json"), null);
  // The shape cached before profiles were bound to a viewer
  assertEquals(
    parseProfileCacheEntry(
      JSON.stringify({ updatedAt: NOW, userInfo: USER_INFO }),
    ),
    null,
  );
});

Deno.test("viewerUserId: is the user-id part of the viewer hint", () => {
  assertEquals(viewerUserId("2.3"), 2);
  assertEquals(viewerUserId("0.0"), 0);
});

Deno.test("viewerUserId: a hint not shaped <userId>.<sessionVersion> names nobody", () => {
  assertEquals(viewerUserId("abc"), null);
  assertEquals(viewerUserId(".3"), null);
  assertEquals(viewerUserId("2"), null);
  assertEquals(viewerUserId("2.x"), null);
});

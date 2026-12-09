import { decodeBase64Url } from "@std/encoding/base64url";
import type { Statement } from "../streak.ts";
import type { PushSubscriptionKeys } from "./send.ts";

/**
 * Whether `url` belongs to a push service browsers actually use: Apple's,
 * Google's (Chrome, Android), Mozilla's or Microsoft's (Edge). The server
 * POSTs to stored endpoints, so nothing else may be stored.
 */
const isPushServiceUrl = (url: URL): boolean =>
  url.protocol === "https:" &&
  (url.hostname === "fcm.googleapis.com" ||
    url.hostname.endsWith(".push.apple.com") ||
    url.hostname.endsWith(".push.services.mozilla.com") ||
    url.hostname.endsWith(".notify.windows.com"));

/** The byte length of base64url `value`, or -1 if it isn't base64url */
const decodedLength = (value: unknown): number => {
  if (typeof value !== "string") return -1;
  try {
    return decodeBase64Url(value).length;
  } catch {
    return -1;
  }
};

/**
 * The subscription in the JSON a browser's `PushSubscription.toJSON()`
 * gives, or an `Error` saying why it can't be pushed to.
 */
export const parsePushSubscription = (
  json: unknown,
): PushSubscriptionKeys | Error => {
  if (typeof json !== "object" || json === null) {
    return new Error("Push subscription must be an object");
  }

  const endpoint = "endpoint" in json ? json.endpoint : undefined;
  if (typeof endpoint !== "string" || !URL.canParse(endpoint)) {
    return new Error("Push subscription needs an endpoint URL");
  }
  if (!isPushServiceUrl(new URL(endpoint))) {
    return new Error("Push subscription endpoint isn't a known push service");
  }

  const keys = "keys" in json ? json.keys : undefined;
  const p256dh = typeof keys === "object" && keys !== null && "p256dh" in keys
    ? keys.p256dh
    : undefined;
  const auth = typeof keys === "object" && keys !== null && "auth" in keys
    ? keys.auth
    : undefined;
  // An uncompressed P-256 point and a 16-byte secret (RFC 8291 §3)
  if (
    typeof p256dh !== "string" || decodedLength(p256dh) !== 65 ||
    decodeBase64Url(p256dh)[0] !== 0x04
  ) {
    return new Error("Push subscription needs a P-256 key as keys.p256dh");
  }
  if (typeof auth !== "string" || decodedLength(auth) !== 16) {
    return new Error("Push subscription needs a 16-byte secret as keys.auth");
  }

  return { endpoint, p256dh, auth };
};

/**
 * Stores `subscription` for `userId` as of `now` (epoch ms), returning its
 * row `id`. An endpoint is one browser, so subscribing it again moves it to
 * whoever did: on a shared device the last user to turn notifications on
 * gets them.
 */
export const toSubscribeStatement = (
  userId: number,
  { endpoint, p256dh, auth }: PushSubscriptionKeys,
  now: number,
): Statement => ({
  sql:
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET
          user_id = excluded.user_id,
          p256dh = excluded.p256dh,
          auth = excluded.auth,
          created_at = excluded.created_at
        RETURNING id`,
  params: [userId, endpoint, p256dh, auth, now],
});

/** Forgets one device of `userId`; another user's is left alone */
export const toUnsubscribeStatement = (
  userId: number,
  endpoint: string,
): Statement => ({
  sql: "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
  params: [userId, endpoint],
});

/** Forgets every device of `userId`, as logging out everywhere does */
export const toUnsubscribeAllStatement = (userId: number): Statement => ({
  sql: "DELETE FROM push_subscriptions WHERE user_id = ?",
  params: [userId],
});

/**
 * Lists the devices of `userIds` as stored subscriptions, skipping banned
 * users: the bank is closed to them, its names and reasons included. Their
 * devices stay stored, so unbanning brings notifications back.
 */
export const toSubscriptionsQuery = (userIds: number[]): Statement => ({
  sql: `SELECT s.id, s.endpoint, s.p256dh, s.auth
          FROM push_subscriptions s
          JOIN users u ON u.id = s.user_id
         WHERE s.user_id IN (${userIds.map(() => "?").join(", ")})
           AND u.banned_at IS NULL
         ORDER BY s.id`,
  params: userIds,
});

/** Drops subscriptions by id, e.g. those a push service reported gone */
export const toForgetStatement = (ids: number[]): Statement => ({
  sql: `DELETE FROM push_subscriptions
         WHERE id IN (${ids.map(() => "?").join(", ")})`,
  params: ids,
});

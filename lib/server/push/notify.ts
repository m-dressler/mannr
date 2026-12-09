import type { PushNotification } from "@lib/common/push.ts";
import type { Statement } from "../streak.ts";
import { deliverPush, type StoredSubscription } from "./deliver.ts";
import type { PushOptions } from "./send.ts";
import { toForgetStatement, toSubscriptionsQuery } from "./subscriptions.ts";
import { parseVapidKey } from "./vapid.ts";

/** Who push services may contact about our pushes (RFC 8292 §2.1) */
const VAPID_SUBJECT = "mailto:no-reply@mannr.org";

const prepare = (db: D1Database, { sql, params }: Statement) =>
  db.prepare(sql).bind(...params);

/**
 * Pushes `notification` to `subscriptions` as of `now` (epoch ms) and
 * forgets those a push service reported gone. Never throws: a notification
 * failing must not fail what triggered it, so errors are logged instead.
 * Meant for `waitUntil`, so the response doesn't wait on push services.
 *
 * `send` performs each request; it is `fetch` but for tests.
 */
export const notifySubscriptions = async (
  env: Pick<Env, "DB" | "VAPID_PRIVATE_KEY">,
  subscriptions: StoredSubscription[],
  notification: PushNotification,
  options: PushOptions,
  now: number,
  send: (request: Request) => Promise<Response> = fetch,
): Promise<void> => {
  try {
    const outcomes = await deliverPush(
      subscriptions,
      notification,
      options,
      { jwk: parseVapidKey(env.VAPID_PRIVATE_KEY), subject: VAPID_SUBJECT },
      now,
      send,
    );
    const gone = outcomes
      .filter(({ outcome }) => outcome === "gone")
      .map(({ id }) => id);
    if (gone.length) await prepare(env.DB, toForgetStatement(gone)).run();
  } catch (error) {
    console.error("Couldn't send push notification", error);
  }
};

/**
 * Pushes `notification` to every device of `userIds`, as
 * {@link notifySubscriptions} does. Never throws.
 */
export const notifyUsers = async (
  env: Pick<Env, "DB" | "VAPID_PRIVATE_KEY">,
  userIds: number[],
  notification: PushNotification,
  options: PushOptions,
  now: number,
  send: (request: Request) => Promise<Response> = fetch,
): Promise<void> => {
  if (!userIds.length) return;
  try {
    const { results } = await prepare(env.DB, toSubscriptionsQuery(userIds))
      .all<StoredSubscription>();
    await notifySubscriptions(env, results, notification, options, now, send);
  } catch (error) {
    console.error("Couldn't send push notification", error);
  }
};

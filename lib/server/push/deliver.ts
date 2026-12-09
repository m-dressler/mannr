import { type PushNotification, toPushMessage } from "@lib/common/push.ts";
import { createEphemeral } from "./encrypt.ts";
import {
  type PushOptions,
  type PushOutcome,
  type PushSender,
  type PushSubscriptionKeys,
  toPushOutcome,
  toPushRequest,
} from "./send.ts";

/** A subscription as stored, identified by its row id */
export type StoredSubscription = PushSubscriptionKeys & { id: number };

/**
 * Pushes `notification` to every one of `subscriptions` in parallel, as of
 * `now` (epoch ms), and reports how each went. A device failing, for any
 * reason, is logged and reported, never thrown: the others still get theirs.
 *
 * `send` performs the request; it is `fetch` but for tests.
 */
export const deliverPush = (
  subscriptions: StoredSubscription[],
  notification: PushNotification,
  options: PushOptions,
  sender: PushSender,
  now: number,
  send: (request: Request) => Promise<Response> = fetch,
): Promise<Array<{ id: number; outcome: PushOutcome }>> =>
  Promise.all(subscriptions.map(async (subscription) => {
    try {
      const response = await send(
        await toPushRequest(
          subscription,
          toPushMessage(notification),
          options,
          sender,
          now,
          await createEphemeral(),
        ),
      );
      const outcome = toPushOutcome(response.status);
      if (outcome === "failed") {
        console.error(
          `Push to subscription ${subscription.id} failed: ${response.status}`,
          await response.text(),
        );
      }
      return { id: subscription.id, outcome };
    } catch (error) {
      console.error(`Push to subscription ${subscription.id} failed`, error);
      return { id: subscription.id, outcome: "failed" as const };
    }
  }));

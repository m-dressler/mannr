import { ApiError, forwardErrors } from "@lib/server/error.ts";
import { notifySubscriptions } from "@lib/server/push/notify.ts";
import {
  parsePushSubscription,
  toSubscribeStatement,
  toUnsubscribeStatement,
} from "@lib/server/push/subscriptions.ts";
import { parseVapidKey, vapidPublicKey } from "@lib/server/push/vapid.ts";
import { BankData } from "../../+types.ts";

/**
 * What the client needs to manage push on a device: the key to subscribe
 * with, and whether the server pushes to the device named by `?endpoint=`.
 */
export type PushStatus = { publicKey: string; subscribed: boolean };

/** The {@link PushStatus} of the device named by `?endpoint=`, if any */
export const onRequestGet: PagesFunction<Env, string, BankData> = async (
  { request, env, data },
) => {
  const endpoint = new URL(request.url).searchParams.get("endpoint");
  const subscribed = endpoint !== null && await env.DB.prepare(
        "SELECT 1 FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
      ).bind(data.token.userId, endpoint).first() !== null;

  return Response.json(
    {
      publicKey: vapidPublicKey(parseVapidKey(env.VAPID_PRIVATE_KEY)),
      subscribed,
    } satisfies PushStatus,
  );
};

/**
 * Turns pushes on for the device whose `PushSubscription` JSON is posted,
 * and greets it with a first notification, proving the whole way works.
 */
export const onRequestPost = forwardErrors<Env, string, BankData>(
  async ({ request, env, data, waitUntil }) => {
    const subscription = parsePushSubscription(
      await request.json().catch(() => null),
    );
    if (subscription instanceof Error) {
      throw new ApiError(subscription.message, 400, "invalid_subscription");
    }

    const now = Date.now();
    const { sql, params } = toSubscribeStatement(
      data.token.userId,
      subscription,
      now,
    );
    const stored = await env.DB.prepare(sql)
      .bind(...params)
      .first<{ id: number }>();
    if (!stored) {
      throw new ApiError(
        "Couldn't store subscription",
        500,
        "subscribe_failed",
      );
    }

    waitUntil(notifySubscriptions(
      env,
      [{ ...subscription, id: stored.id }],
      {
        title: "Mannr",
        body: "Notifications on. The Bank will now bother you like a man.",
        navigate: new URL("/bank/me", request.url).href,
        tag: "welcome",
      },
      { ttlSeconds: 3600, urgency: "normal" },
      now,
    ));

    return new Response(null, { status: 204 });
  },
);

/** Turns pushes off for the device whose `endpoint` is posted as JSON */
export const onRequestDelete = forwardErrors<Env, string, BankData>(
  async ({ request, env, data }) => {
    const body: unknown = await request.json().catch(() => null);
    const endpoint = typeof body === "object" && body !== null &&
        "endpoint" in body
      ? body.endpoint
      : undefined;
    if (typeof endpoint !== "string") {
      throw new ApiError("An endpoint is required", 400, "invalid_endpoint");
    }

    const { sql, params } = toUnsubscribeStatement(data.token.userId, endpoint);
    await env.DB.prepare(sql).bind(...params).run();
    return new Response(null, { status: 204 });
  },
);

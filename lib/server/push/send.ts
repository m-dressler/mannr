import type { PushMessage } from "@lib/common/push.ts";
import {
  encryptPushPayload,
  type Ephemeral,
  type PushTarget,
} from "./encrypt.ts";
import { createVapidAuthorization, type VapidKey } from "./vapid.ts";

/** A browser's push subscription: where to push, and its encryption keys */
export type PushSubscriptionKeys = PushTarget & { endpoint: string };

/**
 * How a push service should treat a message (RFC 8030 §5): how long to hold
 * it for an offline device, how urgently to wake the device, and the topic
 * under which a newer message replaces an undelivered older one.
 */
export type PushOptions = {
  ttlSeconds: number;
  urgency: "very-low" | "low" | "normal" | "high";
  topic?: string;
};

/** The sender's identity: its VAPID key and a contact for push services */
export type PushSender = { jwk: VapidKey; subject: string };

/** RFC 8030 §5.4: at most 32 characters of the base64url alphabet */
const TOPIC_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * The request that delivers `message` to `subscription`, signed as of `now`
 * (epoch ms) and encrypted with `ephemeral` secrets.
 *
 * @throws {RangeError} if `options.topic` is no valid topic, or the message
 *   is too big for one push
 */
export const toPushRequest = async (
  subscription: PushSubscriptionKeys,
  message: PushMessage,
  options: PushOptions,
  sender: PushSender,
  now: number,
  ephemeral: Ephemeral,
): Promise<Request> => {
  if (options.topic !== undefined && !TOPIC_REGEX.test(options.topic)) {
    throw new RangeError(`Invalid push topic: "${options.topic}"`);
  }

  const body = await encryptPushPayload(
    new TextEncoder().encode(JSON.stringify(message)),
    subscription,
    ephemeral,
  );

  const headers = new Headers({
    Authorization: await createVapidAuthorization(
      subscription.endpoint,
      sender.jwk,
      sender.subject,
      now,
    ),
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    TTL: `${options.ttlSeconds}`,
    Urgency: options.urgency,
  });
  if (options.topic !== undefined) headers.set("Topic", options.topic);

  return new Request(subscription.endpoint, { method: "POST", headers, body });
};

/**
 * What a push service's answer means for a subscription: `gone` ones were
 * unsubscribed or expired and should be forgotten; `failed` ones may work
 * again later.
 */
export type PushOutcome = "sent" | "gone" | "failed";

/** The {@link PushOutcome} of a push service's response `status` */
export const toPushOutcome = (status: number): PushOutcome =>
  status >= 200 && status < 300
    ? "sent"
    : status === 404 || status === 410
    ? "gone"
    : "failed";

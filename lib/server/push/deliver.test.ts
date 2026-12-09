/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { deliverPush } from "./deliver.ts";
import type { VapidKey } from "./vapid.ts";

const SENDER = {
  jwk: {
    kty: "EC",
    crv: "P-256",
    d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
    x: "_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA",
    y: "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  } satisfies VapidKey,
  subject: "mailto:no-reply@mannr.org",
};
const NOW = Date.UTC(2026, 11, 9, 12);
const KEYS = {
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const subscription = (id: number) => ({
  id,
  endpoint: `https://web.push.apple.com/device-${id}`,
  ...KEYS,
});
const NOTIFICATION = {
  title: "Mannr",
  body: "Samuel sent you 50 MPs",
  navigate: "https://mannr.org/bank",
};
const OPTIONS = { ttlSeconds: 60, urgency: "normal" } as const;

/** A push service answering each endpoint with the given status, or failing */
const pushService = (answers: Record<string, number | "unreachable">) => {
  const requests: Request[] = [];
  const send = (request: Request) => {
    requests.push(request);
    const answer = answers[request.url];
    return answer === "unreachable"
      ? Promise.reject(new TypeError("Network connection lost"))
      : Promise.resolve(new Response(null, { status: answer }));
  };
  return { send, requests };
};

Deno.test("deliverPush: pushes to every subscription", async () => {
  const { send, requests } = pushService({
    [subscription(1).endpoint]: 201,
    [subscription(2).endpoint]: 201,
  });

  const outcomes = await deliverPush(
    [subscription(1), subscription(2)],
    NOTIFICATION,
    OPTIONS,
    SENDER,
    NOW,
    send,
  );

  assertEquals(requests.map((r) => r.url).sort(), [
    subscription(1).endpoint,
    subscription(2).endpoint,
  ]);
  assertEquals(outcomes, [
    { id: 1, outcome: "sent" },
    { id: 2, outcome: "sent" },
  ]);
});

Deno.test("deliverPush: one device failing doesn't stop the others", async () => {
  const { send } = pushService({
    [subscription(1).endpoint]: "unreachable",
    [subscription(2).endpoint]: 410,
    [subscription(3).endpoint]: 201,
  });

  const outcomes = await deliverPush(
    [subscription(1), subscription(2), subscription(3)],
    NOTIFICATION,
    OPTIONS,
    SENDER,
    NOW,
    send,
  );

  assertEquals(outcomes, [
    { id: 1, outcome: "failed" },
    { id: 2, outcome: "gone" },
    { id: 3, outcome: "sent" },
  ]);
});

Deno.test("deliverPush: no subscriptions push nothing", async () => {
  const { send, requests } = pushService({});
  assertEquals(
    await deliverPush([], NOTIFICATION, OPTIONS, SENDER, NOW, send),
    [],
  );
  assertEquals(requests, []);
});

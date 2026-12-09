/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from "@std/assert";
import { toPushMessage } from "@lib/common/push.ts";
import { createEphemeral, type Ephemeral } from "./encrypt.ts";
import { toPushOutcome, toPushRequest } from "./send.ts";
import type { VapidKey } from "./vapid.ts";

const JWK: VapidKey = {
  kty: "EC",
  crv: "P-256",
  d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  x: "_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA",
  y: "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
};
const NOW = Date.UTC(2026, 11, 9, 12);
const SUBSCRIPTION = {
  endpoint: "https://web.push.apple.com/QGuQyavXutnMSDUpWlDu",
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const MESSAGE = toPushMessage({
  title: "Mannr",
  body: "Samuel sent you 50 MPs",
  navigate: "https://mannr.org/bank/users/2",
});
/** Encryption is covered by its own tests; any fresh secrets do here */
const ephemeral = (): Promise<Ephemeral> => createEphemeral();

Deno.test("toPushRequest: POSTs an aes128gcm body to the subscription's endpoint", async () => {
  const request = await toPushRequest(
    SUBSCRIPTION,
    MESSAGE,
    { ttlSeconds: 3600, urgency: "normal" },
    { jwk: JWK, subject: "mailto:no-reply@mannr.org" },
    NOW,
    await ephemeral(),
  );

  assertEquals(request.method, "POST");
  assertEquals(request.url, SUBSCRIPTION.endpoint);
  assertEquals(request.headers.get("Content-Encoding"), "aes128gcm");
  assertEquals(request.headers.get("Content-Type"), "application/octet-stream");
  assertEquals(
    request.headers.get("Authorization")?.startsWith("vapid t="),
    true,
  );
  // 86-byte header + JSON + delimiter + 16-byte tag
  assertEquals(
    (await request.arrayBuffer()).byteLength,
    86 + new TextEncoder().encode(JSON.stringify(MESSAGE)).length + 1 + 16,
  );
});

Deno.test("toPushRequest: passes on how long, how urgently and under which topic", async () => {
  const request = await toPushRequest(
    SUBSCRIPTION,
    MESSAGE,
    { ttlSeconds: 86_400, urgency: "high", topic: "transaction-7" },
    { jwk: JWK, subject: "mailto:no-reply@mannr.org" },
    NOW,
    await ephemeral(),
  );

  assertEquals(request.headers.get("TTL"), "86400");
  assertEquals(request.headers.get("Urgency"), "high");
  assertEquals(request.headers.get("Topic"), "transaction-7");
});

Deno.test("toPushRequest: sends no Topic unless given one", async () => {
  const request = await toPushRequest(
    SUBSCRIPTION,
    MESSAGE,
    { ttlSeconds: 60, urgency: "normal" },
    { jwk: JWK, subject: "mailto:no-reply@mannr.org" },
    NOW,
    await ephemeral(),
  );

  assertEquals(request.headers.has("Topic"), false);
});

Deno.test("toPushRequest: refuses a topic push services would reject", async () => {
  // At most 32 characters of the base64url alphabet (RFC 8030 §5.4)
  for (const topic of ["transaction 7", "a".repeat(33), "tx/7"]) {
    await assertRejects(
      async () =>
        toPushRequest(
          SUBSCRIPTION,
          MESSAGE,
          { ttlSeconds: 60, urgency: "normal", topic },
          { jwk: JWK, subject: "mailto:no-reply@mannr.org" },
          NOW,
          await ephemeral(),
        ),
      RangeError,
    );
  }
});

Deno.test("toPushOutcome: 2xx means the push service took it", () => {
  assertEquals(toPushOutcome(201), "sent");
  assertEquals(toPushOutcome(200), "sent");
});

Deno.test("toPushOutcome: 404 and 410 mean the subscription is gone for good", () => {
  assertEquals(toPushOutcome(404), "gone");
  assertEquals(toPushOutcome(410), "gone");
});

Deno.test("toPushOutcome: anything else failed, but the subscription may live", () => {
  for (const status of [400, 403, 413, 429, 500, 503]) {
    assertEquals(toPushOutcome(status), "failed", `${status}`);
  }
});

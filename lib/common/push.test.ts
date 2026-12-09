/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { MAX_PLAINTEXT_BYTES } from "@lib/server/push/encrypt.ts";
import {
  MAX_BODY_CHARACTERS,
  MAX_TITLE_CHARACTERS,
  parsePushMessage,
  toPushMessage,
} from "./push.ts";

const NOTIFICATION = {
  title: "Mannr",
  body: "Samuel sent you 50 MPs",
  navigate: "https://mannr.org/bank/users/2",
  tag: "transaction-7",
};

Deno.test("toPushMessage: wraps a notification in Declarative Web Push form", () => {
  assertEquals(toPushMessage(NOTIFICATION), {
    web_push: 8030,
    notification: NOTIFICATION,
  });
});

Deno.test("parsePushMessage: reads back what toPushMessage sent", () => {
  assertEquals(parsePushMessage(toPushMessage(NOTIFICATION)), NOTIFICATION);
});

Deno.test("parsePushMessage: a tag is optional", () => {
  const { tag: _, ...untagged } = NOTIFICATION;
  assertEquals(parsePushMessage(toPushMessage(untagged)), untagged);
});

Deno.test("parsePushMessage: anything else is no notification", () => {
  const valid = toPushMessage(NOTIFICATION);
  for (
    const data of [
      null,
      "Samuel sent you 50 MPs",
      { ...valid, web_push: 8031 },
      { web_push: 8030 },
      { ...valid, notification: { ...NOTIFICATION, title: 1 } },
      { ...valid, notification: { ...NOTIFICATION, navigate: "/bank" } },
      {
        ...valid,
        notification: { ...NOTIFICATION, navigate: "javascript:alert(1)" },
      },
    ]
  ) {
    assertEquals(parsePushMessage(data), null, JSON.stringify(data));
  }
});

Deno.test("toPushMessage: a body too long for a push is cut short", () => {
  const { notification } = toPushMessage({
    ...NOTIFICATION,
    body: `Samuel sent you 5 MPs: ${"a".repeat(5000)}`,
  });
  assertEquals([...notification.body].length, MAX_BODY_CHARACTERS);
  assertEquals(notification.body.endsWith("…"), true);
  assertEquals(
    notification.body.startsWith("Samuel sent you 5 MPs: aaa"),
    true,
  );
});

Deno.test("toPushMessage: a title too long is cut short too", () => {
  const { notification } = toPushMessage({
    ...NOTIFICATION,
    title: "t".repeat(500),
  });
  assertEquals([...notification.title].length, MAX_TITLE_CHARACTERS);
});

Deno.test("toPushMessage: cutting never splits a character", () => {
  // Emoji are two UTF-16 code units; half of one would render as garbage
  const { notification } = toPushMessage({
    ...NOTIFICATION,
    body: "💪".repeat(1000),
  });
  assertEquals(notification.body, `${"💪".repeat(MAX_BODY_CHARACTERS - 1)}…`);
});

Deno.test("toPushMessage: the longest message still fits one push", () => {
  // Control characters are the costliest: JSON escapes each to 6 bytes
  const message = toPushMessage({
    title: "\u0001".repeat(10_000),
    body: "\u0001".repeat(10_000),
    navigate: "https://mannr.org/bank/users/999999",
    tag: "tx-999999999",
  });
  const bytes = new TextEncoder().encode(JSON.stringify(message)).length;
  assertEquals(bytes <= MAX_PLAINTEXT_BYTES, true, `${bytes} bytes`);
});

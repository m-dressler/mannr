/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { parsePushMessage, toPushMessage } from "./push.ts";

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

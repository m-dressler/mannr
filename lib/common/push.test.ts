/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from "@std/assert";
import { MAX_PLAINTEXT_BYTES } from "@lib/server/push/encrypt.ts";
import {
  isQuiet,
  isSyncMessage,
  MAX_BODY_CHARACTERS,
  MAX_TITLE_CHARACTERS,
  parsePushMessage,
  showAndRing,
  SYNC_MESSAGE,
  type SyncMessage,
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
    mutable: true,
    notification: NOTIFICATION,
  });
});

Deno.test("parsePushMessage: a message the worker may not change still reads", () => {
  assertEquals(
    parsePushMessage({ web_push: 8030, notification: NOTIFICATION }),
    NOTIFICATION,
  );
});

Deno.test("parsePushMessage: reads back what toPushMessage sent", () => {
  assertEquals(parsePushMessage(toPushMessage(NOTIFICATION)), NOTIFICATION);
});

Deno.test("parsePushMessage: a tag is optional", () => {
  const { tag: _, ...untagged } = NOTIFICATION;
  assertEquals(parsePushMessage(toPushMessage(untagged)), untagged);
});

Deno.test("parsePushMessage: a quiet spell reads back, and is optional", () => {
  const quiet = { ...NOTIFICATION, quietWithin: 3600 };
  assertEquals(parsePushMessage(toPushMessage(quiet)), quiet);
  assertEquals(parsePushMessage(toPushMessage(NOTIFICATION)), NOTIFICATION);
});

Deno.test("parsePushMessage: a quiet spell must be a positive number of seconds", () => {
  for (const quietWithin of ["3600", -1, 0, Infinity]) {
    assertEquals(
      parsePushMessage({
        web_push: 8030,
        notification: { ...NOTIFICATION, quietWithin },
      }),
      null,
      String(quietWithin),
    );
  }
});

Deno.test("isQuiet: an alert within the quiet spell keeps the next one silent", () => {
  assertEquals(
    isQuiet({ quietWithin: 3600, lastAlertAt: 1_000_000, now: 2_000_000 }),
    true,
  );
});

Deno.test("isQuiet: past the quiet spell, it alerts again", () => {
  assertEquals(
    isQuiet({ quietWithin: 3600, lastAlertAt: 0, now: 3_600_000 }),
    false,
  );
});

Deno.test("isQuiet: never alerted, or no spell to keep, it alerts", () => {
  assertEquals(
    isQuiet({ quietWithin: 3600, lastAlertAt: null, now: 5 }),
    false,
  );
  assertEquals(
    isQuiet({ quietWithin: undefined, lastAlertAt: 4, now: 5 }),
    false,
  );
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

Deno.test("isSyncMessage: only the doorbell is one", () => {
  assertEquals(isSyncMessage(SYNC_MESSAGE), true);
  assertEquals(isSyncMessage(structuredClone(SYNC_MESSAGE)), true);
  for (
    const data of [null, undefined, "bank:sync", {}, { type: "bank:other" }]
  ) {
    assertEquals(isSyncMessage(data), false, JSON.stringify(data));
  }
});

/** An open page that records what the worker posts it */
const openPage = () => {
  const posted: SyncMessage[] = [];
  return {
    posted,
    postMessage: (message: SyncMessage) => posted.push(message),
  };
};

Deno.test("showAndRing: without a notification of the browser's own, shows it and rings every open page", async () => {
  const pages = [openPage(), openPage()];
  let shown = 0;
  await showAndRing({
    browserShows: false,
    show: () => Promise.resolve(void shown++),
    windows: () => Promise.resolve(pages),
  });
  assertEquals(shown, 1);
  assertEquals(pages.map((page) => page.posted), [
    [SYNC_MESSAGE],
    [SYNC_MESSAGE],
  ]);
});

Deno.test("showAndRing: with the browser's own notification, leaves it be and rings every open page", async () => {
  const pages = [openPage(), openPage()];
  let shown = 0;
  await showAndRing({
    browserShows: true,
    show: () => Promise.resolve(void shown++),
    windows: () => Promise.resolve(pages),
  });
  assertEquals(shown, 0);
  assertEquals(pages.map((page) => page.posted), [
    [SYNC_MESSAGE],
    [SYNC_MESSAGE],
  ]);
});

/** An open page whose `postMessage` throws, as a closing one may */
const failingPage = {
  postMessage: () => {
    throw new Error("Gone");
  },
};

Deno.test("showAndRing: the notification shows even if ringing fails", async () => {
  for (
    const windows of [
      () => Promise.reject(new Error("No clients")),
      () => Promise.resolve([failingPage]),
    ]
  ) {
    let shown = 0;
    await showAndRing({
      browserShows: false,
      show: () => Promise.resolve(void shown++),
      windows,
    });
    assertEquals(shown, 1);
  }
});

Deno.test("showAndRing: a page failing to be rung doesn't stop the others", async () => {
  const pages = [openPage(), openPage()];
  await showAndRing({
    browserShows: false,
    show: () => Promise.resolve(),
    windows: () => Promise.resolve([pages[0], failingPage, pages[1]]),
  });
  assertEquals(pages.map((page) => page.posted), [
    [SYNC_MESSAGE],
    [SYNC_MESSAGE],
  ]);
});

Deno.test("showAndRing: pages are rung even if the notification fails, which still fails", async () => {
  const page = openPage();
  await assertRejects(
    () =>
      showAndRing({
        browserShows: false,
        show: () => Promise.reject(new Error("No permission")),
        windows: () => Promise.resolve([page]),
      }),
    Error,
    "No permission",
  );
  assertEquals(page.posted, [SYNC_MESSAGE]);
});

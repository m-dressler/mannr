/// <reference lib="deno.ns" />
import pushSubscriptionsSql from "@lib/d1/push_subscriptions.sql" with {
  type: "text",
};
import usersSql from "@lib/d1/users.sql" with { type: "text" };
import { assertEquals, assertInstanceOf } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import type { Statement } from "../streak.ts";
import {
  parsePushSubscription,
  toForgetStatement,
  toSubscribeStatement,
  toSubscriptionsQuery,
  toUnsubscribeAllStatement,
  toUnsubscribeStatement,
} from "./subscriptions.ts";

const NOW = Date.UTC(2026, 11, 9, 12);
/** RFC 8291's example receiver keys: a well-formed P-256 key and secret */
const KEYS = {
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
/** What `PushSubscription.toJSON()` gives in a browser */
const browserJson = (endpoint: string) => ({
  endpoint,
  expirationTime: null,
  keys: KEYS,
});
const APPLE = "https://web.push.apple.com/QGuQyavXutnMSDUpWlDu";
const GOOGLE = "https://fcm.googleapis.com/fcm/send/abc:def";

/** A fresh database with users 1 and 2 (seeded by users.sql) */
const setupDb = () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(usersSql);
  db.exec(pushSubscriptionsSql);
  return db;
};
const run = (db: DatabaseSync, { sql, params }: Statement) =>
  Number(db.prepare(sql).run(...params).changes);
const all = (db: DatabaseSync, { sql, params }: Statement) =>
  db.prepare(sql).all(...params);
const rows = (db: DatabaseSync) =>
  db.prepare("SELECT user_id, endpoint FROM push_subscriptions ORDER BY id")
    .all();

Deno.test("parsePushSubscription: takes a browser's subscription JSON", () => {
  for (
    const endpoint of [
      APPLE,
      GOOGLE,
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
    ]
  ) {
    assertEquals(parsePushSubscription(browserJson(endpoint)), {
      endpoint,
      ...KEYS,
    });
  }
});

Deno.test("parsePushSubscription: refuses endpoints outside the known push services", () => {
  // The server POSTs to whatever is stored: no making it call anyone else
  for (
    const endpoint of [
      "https://example.com/push",
      "https://fcm.googleapis.com.example.com/push",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://evil.com/?web.push.apple.com",
      "not a url",
    ]
  ) {
    assertInstanceOf(parsePushSubscription(browserJson(endpoint)), Error);
  }
});

Deno.test("parsePushSubscription: refuses keys that can't encrypt a message", () => {
  for (
    const keys of [
      { ...KEYS, p256dh: KEYS.auth },
      { ...KEYS, auth: KEYS.p256dh },
      { ...KEYS, auth: "!!!" },
      { p256dh: KEYS.p256dh },
      null,
    ]
  ) {
    assertInstanceOf(
      parsePushSubscription({ ...browserJson(APPLE), keys }),
      Error,
      JSON.stringify(keys),
    );
  }
  assertInstanceOf(parsePushSubscription("not an object"), Error);
});

Deno.test("toSubscribeStatement: stores a new device", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  assertEquals(rows(db), [{ user_id: 1, endpoint: APPLE }]);
});

Deno.test("toSubscribeStatement: returns the row id, also when resubscribing", () => {
  const db = setupDb();
  const subscribe = (userId: number) => {
    const { sql, params } = toSubscribeStatement(
      userId,
      { endpoint: APPLE, ...KEYS },
      NOW,
    );
    return db.prepare(sql).get(...params);
  };
  assertEquals(subscribe(1), { id: 1 });
  assertEquals(subscribe(2), { id: 1 });
});

Deno.test("toSubscribeStatement: subscribing again from the same browser keeps one row", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW + 1));
  assertEquals(rows(db), [{ user_id: 1, endpoint: APPLE }]);
});

Deno.test("toSubscribeStatement: the browser's pushes go to whoever subscribed last", () => {
  // A shared device: the next user's notifications mustn't reach the last one
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(2, { endpoint: APPLE, ...KEYS }, NOW + 1));
  assertEquals(rows(db), [{ user_id: 2, endpoint: APPLE }]);
});

Deno.test("toUnsubscribeStatement: forgets one device of the user", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(1, { endpoint: GOOGLE, ...KEYS }, NOW));
  assertEquals(run(db, toUnsubscribeStatement(1, APPLE)), 1);
  assertEquals(rows(db), [{ user_id: 1, endpoint: GOOGLE }]);
});

Deno.test("toUnsubscribeStatement: leaves other users' devices alone", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(2, { endpoint: APPLE, ...KEYS }, NOW));
  assertEquals(run(db, toUnsubscribeStatement(1, APPLE)), 0);
  assertEquals(rows(db), [{ user_id: 2, endpoint: APPLE }]);
});

Deno.test("toUnsubscribeAllStatement: forgets all of the user's devices, only theirs", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(2, { endpoint: GOOGLE, ...KEYS }, NOW));
  run(db, toUnsubscribeAllStatement(1));
  assertEquals(rows(db), [{ user_id: 2, endpoint: GOOGLE }]);
});

Deno.test("toSubscriptionsQuery: lists the devices of the given users", () => {
  const db = setupDb();
  const MOZILLA = "https://updates.push.services.mozilla.com/wpush/v2/x";
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(2, { endpoint: GOOGLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(3, { endpoint: MOZILLA, ...KEYS }, NOW));

  assertEquals(
    all(db, toSubscriptionsQuery([1, 3])).map((row) => row.endpoint).sort(),
    [MOZILLA, APPLE].sort(),
  );
  assertEquals(all(db, toSubscriptionsQuery([1, 3]))[0], {
    id: 1,
    endpoint: APPLE,
    ...KEYS,
  });
});

Deno.test("toSubscriptionsQuery: a banned user's devices get nothing, but are kept", () => {
  // The bank is closed to them, names and reasons included; unbanning
  // brings their notifications back without subscribing anew
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(2, { endpoint: GOOGLE, ...KEYS }, NOW));
  db.prepare("UPDATE users SET banned_at = ? WHERE id = 1").run(NOW);

  assertEquals(
    all(db, toSubscriptionsQuery([1, 2])).map((row) => row.endpoint),
    [GOOGLE],
  );
  assertEquals(rows(db).length, 2);
});

Deno.test("toSubscriptionsQuery: nobody to notify lists nothing", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  assertEquals(all(db, toSubscriptionsQuery([])), []);
});

Deno.test("toForgetStatement: drops the given subscriptions", () => {
  const db = setupDb();
  run(db, toSubscribeStatement(1, { endpoint: APPLE, ...KEYS }, NOW));
  run(db, toSubscribeStatement(1, { endpoint: GOOGLE, ...KEYS }, NOW));
  run(db, toForgetStatement([1]));
  assertEquals(rows(db), [{ user_id: 1, endpoint: GOOGLE }]);
});

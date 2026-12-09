/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import pushSubscriptionsSql from "@lib/d1/push_subscriptions.sql" with {
  type: "text",
};
import usersSql from "@lib/d1/users.sql" with { type: "text" };
import { assertEquals } from "@std/assert";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { notifySubscriptions, notifyUsers } from "./notify.ts";

const NOW = Date.UTC(2026, 11, 9, 12);
/** RFC 8291's example sender key as the VAPID secret */
const VAPID_PRIVATE_KEY = JSON.stringify({
  kty: "EC",
  crv: "P-256",
  d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  x: "_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA",
  y: "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
});
/** RFC 8291's example receiver keys */
const KEYS = {
  p256dh:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const NOTIFICATION = {
  title: "+5 MPs",
  body: "Samuel sent you 5 MPs: Carried the couch",
  navigate: "https://mannr.org/bank/users/1",
};
const OPTIONS = { ttlSeconds: 60, urgency: "normal" } as const;
const endpoint = (name: string) => `https://web.push.apple.com/${name}`;

/**
 * A D1 binding over in-memory SQLite, covering only the calls `notify.ts`
 * makes: `prepare(…).bind(…)` then `run()` or `all()`. The cast to the full
 * binding is unchecked, so a new call fails here with a `TypeError`.
 */
const fakeD1 = (db: DatabaseSync) =>
  ({
    prepare: (sql: string) => ({
      bind: (...params: SQLInputValue[]) => ({
        run: () =>
          Promise.resolve({
            meta: { changes: Number(db.prepare(sql).run(...params).changes) },
          }),
        all: () => Promise.resolve({ results: db.prepare(sql).all(...params) }),
      }),
    }),
  }) as unknown as D1Database;

/** A database whose users have the devices given as `[userId, name]` */
const setup = (devices: Array<[number, string]>) => {
  const db = new DatabaseSync(":memory:");
  db.exec(usersSql);
  db.exec(pushSubscriptionsSql);
  for (const [userId, name] of devices) {
    db.prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(userId, endpoint(name), KEYS.p256dh, KEYS.auth, NOW);
  }
  return { db, env: { DB: fakeD1(db), VAPID_PRIVATE_KEY } };
};

/** The device names still stored, in insertion order */
const stored = (db: DatabaseSync) =>
  db.prepare("SELECT endpoint FROM push_subscriptions ORDER BY id").all()
    .map((row) => String(row.endpoint).replace(endpoint(""), ""));

/** A push service answering each device by name, and the names it was sent */
const pushService = (answers: Record<string, number>) => {
  const reached: string[] = [];
  const send = (request: Request) => {
    const name = request.url.replace(endpoint(""), "");
    reached.push(name);
    return Promise.resolve(
      new Response(null, { status: answers[name] ?? 201 }),
    );
  };
  return { send, reached };
};

Deno.test("notifyUsers: forgets devices the push service reports gone, only those", async () => {
  const { db, env } = setup([[1, "gone"], [1, "expired"], [1, "fine"], [
    1,
    "flaky",
  ]]);
  const { send } = pushService({ gone: 410, expired: 404, flaky: 503 });

  await notifyUsers(env, [1], NOTIFICATION, OPTIONS, NOW, send);

  assertEquals(stored(db), ["fine", "flaky"]);
});

Deno.test("notifyUsers: pushes to the given users' devices only", async () => {
  const { env } = setup([[1, "mine"], [2, "theirs"], [3, "also-mine"]]);
  const { send, reached } = pushService({});

  await notifyUsers(env, [1, 3], NOTIFICATION, OPTIONS, NOW, send);

  assertEquals(reached.sort(), ["also-mine", "mine"]);
});

Deno.test("notifyUsers: nobody to notify pushes nothing", async () => {
  const { env } = setup([[1, "mine"]]);
  const { send, reached } = pushService({});

  await notifyUsers(env, [], NOTIFICATION, OPTIONS, NOW, send);

  assertEquals(reached, []);
});

Deno.test("notifySubscriptions: never throws, even without a usable VAPID key", async () => {
  const { db, env } = setup([[1, "mine"]]);
  const { send, reached } = pushService({});

  await notifySubscriptions(
    { ...env, VAPID_PRIVATE_KEY: "not a key" },
    [{ id: 1, endpoint: endpoint("mine"), ...KEYS }],
    NOTIFICATION,
    OPTIONS,
    NOW,
    send,
  );

  assertEquals(reached, []);
  assertEquals(stored(db), ["mine"]);
});

/// <reference lib="deno.ns" />
/// <reference path="../types.d.ts" />
import { BANK_USER_ID } from "@lib/common/displayName.ts";
import { formatCursor, SYNC_EPOCH } from "@lib/server/sync/cursor.ts";
import type { SyncPayload } from "@lib/server/sync/payload.ts";
import { fakeD1, globalVersion, setupDb } from "@lib/server/testing/d1.ts";
import { createToken, SESSION_TOKEN_AGE_DAYS } from "@lib/server/token.ts";
import { assert, assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import type { DatabaseSync } from "node:sqlite";
import { onRequest as middleware } from "./+middleware.ts";
import type { BankData, VisitData } from "./+types.ts";
import { onRequestGet as syncHandler } from "./api/sync/+fn.ts";
import { onRequestPost as revoke } from "./api/transactions/[transactionId]/revoke/+fn.ts";
import { onRequestPost as vouch } from "./api/transactions/[transactionId]/vouch/+fn.ts";
import { onRequestPost as ban } from "./api/users/[userId]/ban/+fn.ts";
import { onRequestPost as createTransaction } from "./api/users/[userId]/transactions/+fn.ts";

/** The instant the clock is pinned to, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
const HOUR = 3600_000;
/** A throwaway HS256 key, base64-encoded like `APP_SECRET` */
const SECRET = btoa("a".repeat(32));
const ORIGIN = "https://mannr.org";

/** Seeded users and their roles (see `lib/d1/users.sql`), all at session version 0 */
const ADMIN = { userId: 1, email: "m@dressler.co", roles: 127 };
const SAMUEL = { userId: 2, email: "samuel@sebald.co", roles: 31 };
const SELINA = { userId: 3, email: "selina.c.fischer@outlook.de", roles: 31 };
const ALINA = { userId: 4, email: "alinasebald@icloud.com", roles: 7 };

type Actor = typeof ADMIN;

/** Whom a cursor of `actor` names: them, at the seeded session version */
const viewerOf = (actor: Actor) => ({
  userId: actor.userId,
  sessionVersion: 0,
});

/** The seeded transactions (see `lib/d1/transactions.sql`) */
const SEEDED_TRANSACTIONS = [1, 2, 3];
/** The seeded users but the Bank's own, which no listing shows */
const SEEDED_USERS = [1, 2, 3, 4, 5, 6];

/**
 * A fresh database and the `Env` over it. Every streak was counted at
 * {@link NOW}, so a visit then writes nothing. The fakes implement only what
 * the handlers call, so the casts are unchecked: a handler calling more
 * fails with a `TypeError`. Assets are never needed: fetching one fails.
 */
const setup = () => {
  const db = setupDb();
  db.prepare("UPDATE users SET streak_days = 1, streak_at = ?").run(NOW);
  const env = {
    DB: fakeD1(db) as unknown as D1Database,
    KV: {} as KVNamespace,
    APP_SECRET: SECRET,
    RESEND_API_KEY: "",
    VAPID_PRIVATE_KEY: "",
    ASSETS: {
      fetch: () => Promise.reject(new Error("No assets in these tests")),
    },
  };
  return { db, env };
};

type TestEnv = ReturnType<typeof setup>["env"];

/**
 * The context a Pages Function is called with. The cast claims the `cf`
 * properties Cloudflare attaches to incoming requests; no handler here
 * reads them.
 */
const context = <Data extends Record<string, unknown>, Params extends string>(
  { request, env, data, params, next, background = [] }: {
    request: Request;
    env: TestEnv;
    data: Data;
    params: Record<Params, string>;
    next: () => Promise<Response>;
    background?: Promise<unknown>[];
  },
) => ({
  request: request as Request<unknown, IncomingRequestCfProperties>,
  env,
  data,
  params,
  next,
  functionPath: "",
  waitUntil: (promise: Promise<unknown>) => background.push(promise),
  passThroughOnException: () => {},
});

const notFound = () => Promise.resolve(new Response("next", { status: 404 }));

/**
 * Asks `/bank/api/sync` as `actor`, through the `/bank` middleware as a
 * page's script would: past `since` if given, revalidating `etag` if given
 */
const sync = async (
  env: TestEnv,
  actor: Actor,
  { since, etag }: { since?: string; etag?: string } = {},
) => {
  const session = await createToken(
    SECRET,
    SESSION_TOKEN_AGE_DAYS * 86_400,
    { ...actor, sessionVersion: 0 },
    Date.now(),
  );
  const url = new URL(`${ORIGIN}/bank/api/sync`);
  if (since !== undefined) url.searchParams.set("since", since);
  const request = new Request(url, {
    headers: {
      Accept: "application/json",
      Cookie: `session=${session}; bank_viewer=${actor.userId}.0`,
      ...etag !== undefined && { "If-None-Match": etag },
    },
  });
  // Empty until the middleware fills it in for the handler behind it
  const data = {} as BankData & VisitData;
  return await middleware(context({
    request,
    env,
    data,
    params: {},
    next: async () =>
      await syncHandler(
        context({ request, env, data, params: {}, next: notFound }),
      ),
  }));
};

/** {@link sync}, asserting a 200 and yielding its body */
const syncBody = async (
  env: TestEnv,
  actor: Actor,
  options?: { since?: string; etag?: string },
) => {
  const response = await sync(env, actor, options);
  assertEquals(response.status, 200);
  return await response.json() as SyncPayload;
};

/** The ids of the rows a sync answer holds, per kind */
const ids = ({ users, transactions, vouches }: SyncPayload) => ({
  users: users.map(({ id }) => id),
  transactions: transactions.map(({ id }) => id),
  vouches: vouches.map((
    { transaction_id, voucher_user_id },
  ) => [transaction_id, voucher_user_id]),
});

/**
 * Calls a write `handler` as `actor`, posting `form` to `path` and asking
 * for JSON as the pages do, and waits for its notifications to settle.
 * Fails unless it answers 200.
 */
const write = async <Params extends string>(
  handler: PagesFunction<Env, Params, BankData>,
  { env, actor, path, params, form = {} }: {
    env: TestEnv;
    actor: Actor;
    path: string;
    params: Record<Params, string>;
    form?: Record<string, string>;
  },
) => {
  const background: Promise<unknown>[] = [];
  const response = await handler(context({
    request: new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams(form),
    }),
    env,
    data: { token: { ...actor, sessionVersion: 0 } },
    params,
    next: notFound,
    background,
  }));
  await Promise.all(background);
  assertEquals(response.status, 200, await response.clone().text());
  return response;
};

/** Creates a transaction on `userId`'s page as `actor`, yielding its id */
const create = async (
  env: TestEnv,
  actor: Actor,
  userId: number,
  fields: Record<string, string>,
) => {
  const response = await write(createTransaction, {
    env,
    actor,
    path: `/bank/api/users/${userId}/transactions`,
    params: { userId: String(userId) },
    form: { client_key: crypto.randomUUID(), ...fields },
  });
  return (await response.json() as { transaction: { id: number } })
    .transaction.id;
};

/** Vouches for or revokes transaction `id` as `actor` */
const actOn = (
  action: "vouch" | "revoke",
  env: TestEnv,
  actor: Actor,
  id: number,
) =>
  write(action === "vouch" ? vouch : revoke, {
    env,
    actor,
    path: `/bank/api/transactions/${id}/${action}`,
    params: { transactionId: String(id) },
  });

/** A mint of 100 to Selina by the admin: pending, needing 3 vouches, 1 given */
const pendingMint = (env: TestEnv) =>
  create(env, ADMIN, SELINA.userId, {
    mode: "create",
    reason: "Gym",
    delta: "100",
  });

Deno.test("sync: from nothing, the full state as of the version read", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  const response = await sync(env, SAMUEL);
  const body = await response.json() as SyncPayload;

  const cursor = formatCursor(viewerOf(SAMUEL), globalVersion(db));
  assertEquals(response.headers.get("ETag"), `"${cursor}"`);
  assertEquals(response.headers.get("Cache-Control"), "private, no-store");
  assertEquals(body.cursor, cursor);
  assertEquals(body.full, true);
  assertEquals(ids(body), {
    users: SEEDED_USERS,
    transactions: SEEDED_TRANSACTIONS,
    vouches: [],
  });
  assertEquals(body.counts, { users: 6, transactions: 3, vouches: 0 });
  assertEquals(body.events, []);
});

Deno.test("sync: the viewer's own private profile comes with every answer", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { viewer } = await syncBody(env, SAMUEL);

  assertEquals(
    [viewer.userId, viewer.email, viewer.roles, viewer.referrer_name],
    [SAMUEL.userId, SAMUEL.email, SAMUEL.roles, "Mauritz Dressler"],
  );
});

Deno.test("sync: others' private fields and client keys are never sent", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const CLIENT_KEY = "only-its-creator-knows";
  await create(env, ADMIN, SELINA.userId, {
    mode: "create",
    reason: "Gym",
    delta: "100",
    client_key: CLIENT_KEY,
  });

  const response = await sync(env, SAMUEL);
  const text = await response.text();
  const body = JSON.parse(text) as SyncPayload;

  assertEquals(
    body.users.map((user) => Object.keys(user).sort()),
    body.users.map(
      () => [
        "banned",
        "first_name",
        "gravatarId",
        "id",
        "last_name",
        "mayVouch",
        "mps",
      ],
    ),
  );
  for (
    const secret of [
      ADMIN.email,
      SELINA.email,
      CLIENT_KEY,
      "client_key",
      "session_version",
      "banned_at",
    ]
  ) {
    assert(!text.includes(secret), secret);
  }
  // Only the viewer's own email and reserved balance travel, in `viewer`
  assert(text.includes(SAMUEL.email));
});

Deno.test("sync: an unchanged state is answered 304, without a body", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);

  const response = await sync(env, SAMUEL, { since: cursor });

  assertEquals(response.status, 304);
  assertEquals(await response.text(), "");
  assertEquals(response.headers.get("ETag"), `"${cursor}"`);
  assertEquals(response.headers.get("Cache-Control"), "private, no-store");
});

Deno.test("sync: a transfer brings its transaction and both balances", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);

  const id = await create(env, SAMUEL, SELINA.userId, {
    mode: "transfer",
    reason: "Lunch",
    delta: "60",
  });
  const body = await syncBody(env, SAMUEL, {
    since: cursor,
    etag: `"${cursor}"`,
  });

  assertEquals(body.full, false);
  assertEquals(ids(body), {
    users: [SAMUEL.userId, SELINA.userId],
    transactions: [id],
    vouches: [],
  });
  assertEquals(body.users.map(({ mps }) => mps), [940, 70]);
  assertEquals(body.counts, { users: 6, transactions: 4, vouches: 0 });
});

Deno.test("sync: a pending mint brings it, and its creator's vouch, to everyone", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const adminsBefore = await syncBody(env, ADMIN);
  const samuelsBefore = await syncBody(env, SAMUEL);

  const id = await pendingMint(env);
  const admins = await syncBody(env, ADMIN, { since: adminsBefore.cursor });
  const samuels = await syncBody(env, SAMUEL, {
    since: samuelsBefore.cursor,
  });

  for (const body of [admins, samuels]) {
    assertEquals(ids(body), {
      users: [],
      transactions: [id],
      vouches: [[id, ADMIN.userId]],
    });
    assertEquals(body.counts.vouches, 1);
  }
  assertEquals(
    [admins.transactions[0].status, admins.transactions[0].vouch_count],
    ["pending", 1],
  );
});

Deno.test("sync: a vouch short of the threshold brings the transaction and the voucher's vouch", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const id = await pendingMint(env);
  const { cursor } = await syncBody(env, SAMUEL);

  await actOn("vouch", env, SAMUEL, id);
  const body = await syncBody(env, SAMUEL, { since: cursor });

  assertEquals(ids(body), {
    users: [],
    transactions: [id],
    vouches: [[id, SAMUEL.userId]],
  });
  assertEquals(
    [body.transactions[0].status, body.transactions[0].vouch_count],
    ["pending", 2],
  );
});

Deno.test("sync: the vouch that activates a mint brings it and the recipient's balance", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const id = await pendingMint(env);
  await actOn("vouch", env, SAMUEL, id);
  const { cursor } = await syncBody(env, SAMUEL);

  await actOn("vouch", env, ALINA, id);
  const body = await syncBody(env, SAMUEL, { since: cursor });

  // Who vouched is no secret: Samuel learns Alina's vouch too
  assertEquals(ids(body), {
    users: [SELINA.userId],
    transactions: [id],
    vouches: [[id, ALINA.userId]],
  });
  assertEquals(
    [body.transactions[0].status, body.transactions[0].vouch_count],
    ["active", 3],
  );
  assertEquals(body.users[0].mps, 110);
});

Deno.test("sync: a revocation brings the transaction and the balance it undoes", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const id = await pendingMint(env);
  await actOn("vouch", env, SAMUEL, id);
  await actOn("vouch", env, ALINA, id);
  const { cursor } = await syncBody(env, SAMUEL);

  await actOn("revoke", env, ADMIN, id);
  const body = await syncBody(env, SAMUEL, { since: cursor });

  assertEquals(ids(body), {
    users: [SELINA.userId],
    transactions: [id],
    vouches: [],
  });
  assertEquals(body.transactions[0].status, "revoked");
  assertEquals(body.transactions[0].revoked_by_user_id, ADMIN.userId);
  assertEquals(body.users[0].mps, 10);
});

Deno.test("sync: a ban brings the banned user, marked so", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);

  await write(ban, {
    env,
    actor: ADMIN,
    path: `/bank/api/users/${ALINA.userId}/ban`,
    params: { userId: String(ALINA.userId) },
  });
  const body = await syncBody(env, SAMUEL, { since: cursor });

  assertEquals(ids(body), {
    users: [ALINA.userId],
    transactions: [],
    vouches: [],
  });
  assertEquals(body.users[0].banned, true);
});

Deno.test("sync: a name change brings the renamed user", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);

  db.prepare("UPDATE users SET first_name = 'Lina' WHERE id = ?")
    .run(SELINA.userId);
  const body = await syncBody(env, SAMUEL, { since: cursor });

  assertEquals(ids(body), {
    users: [SELINA.userId],
    transactions: [],
    vouches: [],
  });
  assertEquals(body.users[0].first_name, "Lina");
});

Deno.test("sync: the request that extends the streak brings it, then the state is unchanged", async () => {
  using time = new FakeTime(NOW);
  const { env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);
  time.tick(25 * HOUR);

  const response = await sync(env, SAMUEL, {
    since: cursor,
    etag: `"${cursor}"`,
  });
  const body = await response.json() as SyncPayload;
  const again = await sync(env, SAMUEL, {
    since: body.cursor,
    etag: `"${body.cursor}"`,
  });

  assertEquals(response.status, 200);
  assertEquals(ids(body), {
    users: [SAMUEL.userId],
    transactions: [],
    vouches: [],
  });
  assertEquals(body.viewer.streak_days, 2);
  assertEquals(body.events, []);
  assertEquals(again.status, 304);
});

Deno.test("sync: a streak payout is an event of the paying request only", async () => {
  using time = new FakeTime(NOW);
  const { db, env } = setup();
  db.prepare("UPDATE users SET streak_days = 2 WHERE id = ?")
    .run(SAMUEL.userId);
  const { cursor } = await syncBody(env, SAMUEL);
  time.tick(25 * HOUR);

  const paying = await syncBody(env, SAMUEL, {
    since: cursor,
    etag: `"${cursor}"`,
  });
  const next = await sync(env, SAMUEL, { since: paying.cursor });
  const resync = await syncBody(env, SAMUEL);

  assertEquals(paying.events, [{ type: "streak_reward", mps: 5 }]);
  assertEquals(paying.transactions.length, 1);
  assertEquals(paying.transactions[0].reason, "3-Day Login Streak");
  assertEquals(paying.viewer.mps, 1005);
  assertEquals(next.status, 304);
  assertEquals(resync.events, []);
});

Deno.test("sync: a cursor of another epoch or a malformed one gets everything", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const version = globalVersion(db);

  for (const since of [`${SYNC_EPOCH + 1}.${version}`, "garbage", ""]) {
    const body = await syncBody(env, SAMUEL, { since });
    assertEquals(body.full, true, since);
    assertEquals(ids(body), {
      users: SEEDED_USERS,
      transactions: SEEDED_TRANSACTIONS,
      vouches: [],
    }, since);
  }
});

Deno.test("sync: a full resync is never answered 304, whatever tag it sends", async () => {
  // A client that drifted asks for everything, but may still send its tag
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { cursor } = await syncBody(env, SAMUEL);
  const etag = `"${cursor}"`;

  const withoutSince = await syncBody(env, SAMUEL, { etag });
  const sinceZero = await syncBody(env, SAMUEL, {
    since: formatCursor(viewerOf(SAMUEL), 0),
    etag,
  });

  assertEquals([withoutSince.full, sinceZero.full], [true, true]);
  assertEquals(ids(withoutSince).users, SEEDED_USERS);
});

Deno.test("sync: another viewer's cursor gets everything, never a 304", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const admins = await syncBody(env, ADMIN);

  const body = await syncBody(env, SAMUEL, {
    since: admins.cursor,
    etag: `"${admins.cursor}"`,
  });

  assertEquals(body.full, true);
  assertEquals(body.viewer.userId, SAMUEL.userId);
  assert(body.cursor !== admins.cursor);
});

Deno.test("sync: a cursor ahead of the server gets everything, and the server's cursor", async () => {
  // e.g. after restoring or reseeding the database reset its version
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const version = globalVersion(db);

  const body = await syncBody(env, SAMUEL, {
    since: formatCursor(viewerOf(SAMUEL), version + 1000),
  });

  assertEquals(body.full, true);
  assertEquals(ids(body), {
    users: SEEDED_USERS,
    transactions: SEEDED_TRANSACTIONS,
    vouches: [],
  });
  assertEquals(body.cursor, formatCursor(viewerOf(SAMUEL), version));
});

/**
 * A D1 binding over `db` that calls `hook` with the SQL of each statement
 * it runs on its own, outside a batch: there, `hook` can stand in for a
 * write landing between two separate reads.
 */
const hooked = (db: DatabaseSync, hook: (sql: string) => void) => {
  const base = fakeD1(db);
  type FakeStatement = ReturnType<typeof base.prepare>;
  const wrap = (statement: FakeStatement): FakeStatement => ({
    ...statement,
    bind: (...values) => wrap(statement.bind(...values)),
    first: () => {
      hook(statement.sql);
      return statement.first();
    },
    all: () => {
      hook(statement.sql);
      return statement.all();
    },
    run: () => {
      hook(statement.sql);
      return statement.run();
    },
  });
  return { ...base, prepare: (sql: string) => wrap(base.prepare(sql)) };
};

Deno.test("sync: an answer is one snapshot: whatever it names, it holds, as counted", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  /** Welcomes a new member with a mint Samuel vouched for, once */
  let written = false;
  const welcome = (sql: string) => {
    if (written || !/transactions|transaction_vouches|COUNT/.test(sql)) return;
    written = true;
    db.prepare(
      `INSERT INTO users (id, created_at, email, first_name, last_name,
                          referrer, streak_days, streak_at)
       VALUES (50, 0, 'new@example.com', 'New', 'User', 1, 1, ?)`,
    ).run(NOW);
    const { id } = db.prepare(
      `INSERT INTO transactions (recipient_user_id, delta, reason,
         transaction_type, created_by_user_id, status, required_vouches)
       VALUES (50, 100, 'Welcome', 'mint', 1, 'pending', 3) RETURNING id`,
    ).get() as { id: number };
    db.prepare(
      `INSERT INTO transaction_vouches (transaction_id, voucher_user_id)
       VALUES (?, ?)`,
    ).run(id, SAMUEL.userId);
  };

  const body = await syncBody(
    { ...env, DB: hooked(db, welcome) as unknown as D1Database },
    SAMUEL,
  );

  const userIds = new Set(ids(body).users);
  const named = body.transactions.flatMap((t) => [
    t.recipient_user_id,
    t.sender_user_id,
    t.created_by_user_id,
    t.revoked_by_user_id,
  ]).filter((id): id is number => id !== null && id !== BANK_USER_ID);
  assertEquals(named.filter((id) => !userIds.has(id)), []);
  const transactionIds = new Set(ids(body).transactions);
  assertEquals(
    body.vouches.filter(({ transaction_id, voucher_user_id }) =>
      !transactionIds.has(transaction_id) || !userIds.has(voucher_user_id)
    ),
    [],
  );
  assertEquals(body.counts, {
    users: body.users.length,
    transactions: body.transactions.length,
    vouches: body.vouches.length,
  });
});

Deno.test("sync: merging every answer by id holds exactly the rows counted", async () => {
  // What the client's drift guard relies on
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const first = await syncBody(env, SAMUEL);
  const held = {
    users: new Set(ids(first).users),
    transactions: new Set(ids(first).transactions),
    vouches: new Set(ids(first).vouches.map((vouch) => vouch.join())),
  };

  const id = await pendingMint(env);
  await actOn("vouch", env, SAMUEL, id);
  await create(env, SAMUEL, SELINA.userId, {
    mode: "transfer",
    reason: "Lunch",
    delta: "5",
  });
  const update = await syncBody(env, SAMUEL, { since: first.cursor });
  ids(update).users.forEach((userId) => held.users.add(userId));
  ids(update).transactions.forEach((txId) => held.transactions.add(txId));
  ids(update).vouches.forEach((vouch) => held.vouches.add(vouch.join()));

  assertEquals(update.counts, {
    users: held.users.size,
    transactions: held.transactions.size,
    vouches: held.vouches.size,
  });
  // The pending mint's creator's vouch, and Samuel's
  assertEquals(update.counts, { users: 6, transactions: 5, vouches: 2 });
});

Deno.test("sync: a banned viewer is answered 403 { banned: true }", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  db.prepare("UPDATE users SET banned_at = ? WHERE id = ?")
    .run(NOW / 1000, SAMUEL.userId);

  const response = await sync(env, SAMUEL);

  assertEquals(response.status, 403);
  assertEquals(await response.json(), { banned: true });
});

Deno.test("sync: after logging out everywhere, 401 { loggedOut: true }", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  db.prepare("UPDATE users SET session_version = 1 WHERE id = ?")
    .run(SAMUEL.userId);

  const response = await sync(env, SAMUEL);

  assertEquals(response.status, 401);
  assertEquals(await response.json(), { loggedOut: true });
});

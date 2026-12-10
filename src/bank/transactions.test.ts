/// <reference lib="deno.ns" />
/// <reference path="../types.d.ts" />
import { fakeD1, setupDb } from "@lib/server/testing/d1.ts";
import {
  type Balance,
  TRANSACTION_COLUMNS,
  type TransactionChange,
} from "@lib/server/transaction/view.ts";
import { assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import type { DatabaseSync } from "node:sqlite";
import type { BankData } from "./+types.ts";
import { MAX_ASKED } from "@lib/server/transaction/ask.ts";
import {
  type AskAnswer,
  onRequestPost as ask,
} from "./api/transactions/[transactionId]/ask/+fn.ts";
import { onRequestPost as revoke } from "./api/transactions/[transactionId]/revoke/+fn.ts";
import { onRequestPost as vouch } from "./api/transactions/[transactionId]/vouch/+fn.ts";
import {
  type CreatedTransaction,
  onRequestPost as createTransaction,
} from "./api/users/[userId]/transactions/+fn.ts";

/** The instant the clock is pinned to, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
const ORIGIN = "https://mannr.org";

/** Seeded users and their roles (see `lib/d1/users.sql`) */
const ADMIN = { userId: 1, email: "m@dressler.co", roles: 127 };
const SAMUEL = { userId: 2, email: "samuel@sebald.co", roles: 31 };
const SELINA = { userId: 3, email: "selina.c.fischer@outlook.de", roles: 31 };
/** Alina, made to only access the bank and vouch: neither transfer nor mint */
const ALINA = { userId: 4, email: "alinasebald@icloud.com", roles: 0b101 };

type Actor = typeof ADMIN;

/**
 * A fresh database and the `Env` over it. The fake D1 implements only the
 * calls the handlers make, so the cast to the full binding is unchecked: a
 * handler calling more fails these tests with a `TypeError`.
 */
const setup = () => {
  const db = setupDb();
  const env = {
    DB: fakeD1(db) as unknown as D1Database,
    KV: {} as KVNamespace,
    APP_SECRET: "",
    RESEND_API_KEY: "",
    VAPID_PRIVATE_KEY: "",
    ASSETS: { fetch },
  };
  return { db, env };
};

type TestEnv = ReturnType<typeof setup>["env"];

/**
 * Calls `handler` as `actor` with `params`, collecting what it hands to
 * `waitUntil` (i.e. notifications) and waiting for that to settle.
 */
const call = async <Params extends string>(
  handler: PagesFunction<Env, Params, BankData>,
  { request, env, actor, params }: {
    request: Request;
    env: TestEnv;
    actor: Actor;
    params: Record<Params, string>;
  },
) => {
  const background: Promise<unknown>[] = [];
  const response = await handler({
    request: request as Request<unknown, IncomingRequestCfProperties>,
    env,
    data: { token: { ...actor, sessionVersion: 0 } },
    params,
    next: () => Promise.resolve(new Response("next", { status: 404 })),
    functionPath: "",
    waitUntil: (promise: Promise<unknown>) => background.push(promise),
    passThroughOnException: () => {},
  });
  await Promise.all(background);
  return { response, notifications: background.length };
};

/** Posts the create form on `userId`'s page as `actor`, as the page does */
const postCreate = (
  env: TestEnv,
  actor: Actor,
  userId: number,
  fields: Record<string, string>,
) =>
  call(createTransaction, {
    request: new Request(`${ORIGIN}/bank/api/users/${userId}/transactions`, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams(fields),
    }),
    env,
    actor,
    params: { userId: String(userId) },
  });

const setBalance = (db: DatabaseSync, id: number, mps: number) =>
  db.prepare("UPDATE users SET mps = ?, reserved_mps = 0 WHERE id = ?")
    .run(mps, id);

const balanceOf = (db: DatabaseSync, id: number): Balance =>
  db.prepare("SELECT id AS userId, mps, reserved_mps FROM users WHERE id = ?")
    .get(id) as Balance;

/** The transactions created through the handlers, beyond the seeds */
const createdCount = (db: DatabaseSync) =>
  Number(
    db.prepare(
      "SELECT COUNT(*) AS n FROM transactions WHERE client_key IS NOT NULL",
    ).get()?.n,
  );

/** Transaction `id` as every member may see it */
const visibleTransaction = (db: DatabaseSync, id: number) =>
  db.prepare(
    `SELECT ${TRANSACTION_COLUMNS.join(", ")} FROM transactions WHERE id = ?`,
  ).get(id);

Deno.test("create: of two transfers of 60 from 100, one goes through and one is refused", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);
  setBalance(db, SELINA.userId, 10);
  const send = (key: string) =>
    postCreate(env, SAMUEL, SELINA.userId, {
      mode: "transfer",
      reason: "Lunch",
      delta: "60",
      client_key: key,
    });

  const [first, second] = await Promise.all([send("key-1"), send("key-2")]);

  assertEquals(
    [first.response.status, second.response.status],
    [200, 400],
  );
  assertEquals(second.response.headers.get("X-Toast"), "insufficient_balance");
  assertEquals(balanceOf(db, SAMUEL.userId).mps, 40);
  assertEquals(balanceOf(db, SELINA.userId).mps, 70);
  assertEquals(createdCount(db), 1);
});

Deno.test("create: answers with the transaction as members see it, and fresh balances", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);
  setBalance(db, SELINA.userId, 10);

  const { response } = await postCreate(env, SAMUEL, SELINA.userId, {
    mode: "transfer",
    reason: "Lunch",
    delta: "60",
    client_key: "key-1",
  });
  const created = await response.json() as CreatedTransaction;

  assertEquals(response.headers.get("X-Toast"), "transaction_success");
  assertEquals(
    Object.fromEntries(
      TRANSACTION_COLUMNS.map((
        column,
      ) => [column, created.transaction[column]]),
    ),
    visibleTransaction(db, created.transaction.id),
  );
  assertEquals(created.transaction.direction, "incoming");
  assertEquals(created.balances, [
    { userId: SAMUEL.userId, mps: 40, reserved_mps: 0 },
    { userId: SELINA.userId, mps: 70, reserved_mps: 0 },
  ]);
});

Deno.test("create: a negative transfer takes from the profile owner", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);
  setBalance(db, SELINA.userId, 50);

  const { response } = await postCreate(env, SAMUEL, SELINA.userId, {
    mode: "transfer",
    reason: "Debt",
    delta: "30",
    negative: "on",
    client_key: "key-1",
  });
  const { transaction, balances } = await response.json() as CreatedTransaction;

  assertEquals(
    [
      transaction.sender_user_id,
      transaction.recipient_user_id,
      transaction.delta,
    ],
    [SELINA.userId, SAMUEL.userId, 30],
  );
  // On Selina's page, she sent it
  assertEquals(transaction.direction, "outgoing");
  assertEquals(balances.map(({ mps }) => mps), [130, 20]);
});

Deno.test("create: a submit retried with its client_key returns the transaction once", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 200);
  setBalance(db, SELINA.userId, 10);
  const send = () =>
    postCreate(env, SAMUEL, SELINA.userId, {
      mode: "transfer",
      reason: "Lunch",
      delta: "60",
      client_key: "key-1",
    });

  const first = await send();
  const retry = await send();

  assertEquals([first.response.status, retry.response.status], [200, 200]);
  assertEquals(await retry.response.json(), await first.response.json());
  assertEquals(createdCount(db), 1);
  assertEquals(balanceOf(db, SAMUEL.userId).mps, 140);
  // Only the request that created it tells anyone
  assertEquals([first.notifications, retry.notifications], [1, 0]);
});

Deno.test("create: two users' identical keys neither clash nor leak", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);
  setBalance(db, SELINA.userId, 100);
  const fields = { mode: "transfer", reason: "Lunch", client_key: "same" };

  const samuels = await postCreate(env, SAMUEL, SELINA.userId, {
    ...fields,
    delta: "10",
  });
  const selinas = await postCreate(env, SELINA, SAMUEL.userId, {
    ...fields,
    delta: "25",
  });

  assertEquals([samuels.response.status, selinas.response.status], [200, 200]);
  const [mine, theirs] = await Promise.all(
    [samuels, selinas].map(async ({ response }) =>
      (await response.json() as CreatedTransaction).transaction
    ),
  );
  assertEquals(
    [
      mine.created_by_user_id,
      mine.delta,
      theirs.created_by_user_id,
      theirs.delta,
    ],
    [SAMUEL.userId, 10, SELINA.userId, 25],
  );
  assertEquals(createdCount(db), 2);
});

Deno.test("create: a submit without a client_key still creates", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);

  const { response } = await postCreate(env, SAMUEL, SELINA.userId, {
    mode: "transfer",
    reason: "Lunch",
    delta: "10",
  });

  assertEquals(response.status, 200);
  assertEquals(balanceOf(db, SAMUEL.userId).mps, 90);
});

Deno.test("create: a third party's mint carries their vouch and stays pending", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const before = balanceOf(db, SELINA.userId);

  const { response, notifications } = await postCreate(
    env,
    ADMIN,
    SELINA.userId,
    { mode: "create", reason: "Gym", delta: "40", client_key: "key-1" },
  );
  const { transaction, balances } = await response.json() as CreatedTransaction;

  assertEquals(response.headers.get("X-Toast"), "transaction_created");
  assertEquals(
    [transaction.status, transaction.vouch_count, transaction.required_vouches],
    ["pending", 1, 2],
  );
  assertEquals(transaction.creator_name, "Mauritz");
  assertEquals(balances, [before]);
  assertEquals(notifications, 1);
});

Deno.test("create: a self-penalty is approved outright", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SELINA.userId, 100);

  const { response } = await postCreate(env, SELINA, SELINA.userId, {
    mode: "create",
    reason: "Complained",
    delta: "20",
    negative: "on",
    client_key: "key-1",
  });
  const { transaction, balances } = await response.json() as CreatedTransaction;

  assertEquals([transaction.status, transaction.vouch_count], ["active", 0]);
  assertEquals(balances, [{ userId: SELINA.userId, mps: 80, reserved_mps: 0 }]);
});

Deno.test("create: the existing rules still refuse", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, SAMUEL.userId, 100);

  const self = await postCreate(env, SAMUEL, SAMUEL.userId, {
    mode: "transfer",
    reason: "Me",
    delta: "10",
  });
  const noTransferRole = await postCreate(env, ALINA, SELINA.userId, {
    mode: "transfer",
    reason: "Gift",
    delta: "1",
  });
  const noMintRole = await postCreate(env, ALINA, SELINA.userId, {
    mode: "create",
    reason: "Gift",
    delta: "1",
  });

  assertEquals(
    [self, noTransferRole, noMintRole].map((
      { response },
    ) => [response.status, response.headers.get("X-Toast")]),
    [
      [400, "self_transfer"],
      [403, "insufficient_permissions"],
      [403, "insufficient_permissions"],
    ],
  );
  assertEquals(createdCount(db), 0);
});

Deno.test("create: nothing is created on a banned user's page", async () => {
  // Banned users take no part in the bank, as recipients of a gain or a
  // penalty any more than as viewers
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, ADMIN.userId, 100);
  setBalance(db, SELINA.userId, 100);
  db.prepare("UPDATE users SET banned_at = ? WHERE id = ?")
    .run(NOW, SELINA.userId);

  const forms: Record<string, string>[] = [
    { mode: "transfer", reason: "Gift", delta: "10" },
    { mode: "transfer", reason: "Fine", delta: "10", negative: "on" },
    { mode: "create", reason: "Gym", delta: "10" },
    { mode: "create", reason: "Fine", delta: "10", negative: "on" },
  ];
  const attempts = await Promise.all(
    forms.map((fields) => postCreate(env, ADMIN, SELINA.userId, fields)),
  );

  assertEquals(
    attempts.map(({ response }) => [
      response.status,
      response.headers.get("X-Toast"),
    ]),
    Array(4).fill([403, "recipient_banned"]),
  );
  assertEquals(createdCount(db), 0);
  assertEquals(balanceOf(db, ADMIN.userId).mps, 100);
  assertEquals(balanceOf(db, SELINA.userId).mps, 100);
});

Deno.test("create: a retry after the recipient was banned answers what the first created", async () => {
  // The answer to the first submit was lost; the transaction stands
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  setBalance(db, ADMIN.userId, 100);
  const fields = {
    mode: "transfer",
    reason: "Gift",
    delta: "10",
    client_key: "before-ban",
  };
  const first = await postCreate(env, ADMIN, SELINA.userId, fields);
  db.prepare("UPDATE users SET banned_at = ? WHERE id = ?")
    .run(NOW, SELINA.userId);

  const retry = await postCreate(env, ADMIN, SELINA.userId, fields);

  assertEquals(first.response.status, 200);
  assertEquals(retry.response.status, 200);
  assertEquals(createdCount(db), 1);
});

/** Creates a pending mint of 40 to Selina by the admin, one vouch short */
const pendingMint = async (env: TestEnv) => {
  const { response } = await postCreate(env, ADMIN, SELINA.userId, {
    mode: "create",
    reason: "Gym",
    delta: "40",
    client_key: "mint",
  });
  return (await response.json() as CreatedTransaction).transaction;
};

const postOn = (
  handler: PagesFunction<Env, "transactionId", BankData>,
  action: "vouch" | "revoke",
  env: TestEnv,
  actor: Actor,
  transactionId: number,
) =>
  call(handler, {
    request: new Request(
      `${ORIGIN}/bank/api/transactions/${transactionId}/${action}`,
      { method: "POST", body: new FormData() },
    ),
    env,
    actor,
    params: { transactionId: String(transactionId) },
  });

Deno.test("create: a retry of a pending transaction says it's pending", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  await pendingMint(env);

  const { response } = await postCreate(env, ADMIN, SELINA.userId, {
    mode: "create",
    reason: "Gym",
    delta: "40",
    client_key: "mint",
  });

  assertEquals(response.status, 200);
  assertEquals(response.headers.get("X-Toast"), "transaction_created");
});

Deno.test("create: a retry of a since-revoked transaction says so and creates nothing", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  await postOn(revoke, "revoke", env, ADMIN, id);

  const { response, notifications } = await postCreate(
    env,
    ADMIN,
    SELINA.userId,
    { mode: "create", reason: "Gym", delta: "40", client_key: "mint" },
  );

  assertEquals(response.status, 409);
  assertEquals(response.headers.get("X-Toast"), "transaction_revoked");
  assertEquals(createdCount(db), 1);
  assertEquals(notifications, 0);
});

/** How many vouches transaction `id` holds */
const vouchesOn = (db: ReturnType<typeof setup>["db"], id: number) =>
  (db.prepare(
    "SELECT COUNT(*) AS count FROM transaction_vouches WHERE transaction_id = ?",
  ).get(id) as { count: number }).count;

Deno.test("vouch: refused to the parties of the transaction, recording nothing", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  const before = vouchesOn(db, id);

  for (const party of [ADMIN, SELINA]) {
    const { response } = await postOn(vouch, "vouch", env, party, id);
    assertEquals(response.status, 403, party.email);
  }
  assertEquals(vouchesOn(db, id), before);
});

Deno.test("vouch: refused without the vouch role, recording nothing", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  const before = vouchesOn(db, id);

  const withoutRole = { ...SAMUEL, roles: 0b11 };
  const { response } = await postOn(vouch, "vouch", env, withoutRole, id);

  assertEquals(response.status, 403);
  assertEquals(vouchesOn(db, id), before);
});

/** Gives `userId` a device with notifications on */
const subscribe = (db: DatabaseSync, userId: number) =>
  db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, 'key', 'auth', 0)`,
  ).run(userId, `https://push.example/${userId}`);

/** Posts, as `actor`, a request for `userIds` to vouch for `transactionId` */
const postAsk = (
  env: TestEnv,
  actor: Actor,
  transactionId: number,
  userIds: number[],
) => {
  const body = new FormData();
  for (const id of userIds) body.append("user", String(id));
  return call(ask, {
    request: new Request(
      `${ORIGIN}/bank/api/transactions/${transactionId}/ask`,
      { method: "POST", headers: { Accept: "application/json" }, body },
    ),
    env,
    actor,
    params: { transactionId: String(transactionId) },
  });
};

Deno.test("ask: a party asks those who may vouch, hearing who has no notifications", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  subscribe(db, SAMUEL.userId);

  const { response, notifications } = await postAsk(env, ADMIN, id, [
    SAMUEL.userId,
    ALINA.userId,
  ]);

  assertEquals(response.status, 200);
  assertEquals(await response.json() as AskAnswer, {
    asked: [SAMUEL.userId],
    withoutNotifications: [ALINA.userId],
    skipped: [],
  });
  assertEquals(notifications, 1);
});

Deno.test("ask: the transaction's recipient may ask too", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { id } = await pendingMint(env);

  const { response } = await postAsk(env, SELINA, id, [SAMUEL.userId]);

  assertEquals(response.status, 200);
});

Deno.test("ask: someone not party to the transaction may not ask", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { id } = await pendingMint(env);

  const { response, notifications } = await postAsk(env, SAMUEL, id, [
    ALINA.userId,
  ]);

  assertEquals(response.status, 403);
  assertEquals(response.headers.get("X-Toast"), "ask_not_party");
  assertEquals(notifications, 0);
});

Deno.test("ask: a transaction no longer pending needs no vouches", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { id } = await pendingMint(env);
  await postOn(revoke, "revoke", env, ADMIN, id);

  const { response, notifications } = await postAsk(env, ADMIN, id, [
    SAMUEL.userId,
  ]);

  assertEquals(response.status, 409);
  assertEquals(response.headers.get("X-Toast"), "ask_not_pending");
  assertEquals(notifications, 0);
});

Deno.test("ask: asking nobody is refused", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { id } = await pendingMint(env);

  const { response } = await postAsk(env, ADMIN, id, []);

  assertEquals(response.status, 400);
  assertEquals(response.headers.get("X-Toast"), "ask_invalid");
});

Deno.test("ask: more than one request may ask, or what isn't an id, is refused", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();
  const { id } = await pendingMint(env);
  const tooMany = Array.from({ length: MAX_ASKED + 1 }, (_, i) => i + 100);

  for (const users of [tooMany, ["2", "Samuel"], ["2.5"]]) {
    const body = new FormData();
    for (const user of users) body.append("user", String(user));
    const { response, notifications } = await call(ask, {
      request: new Request(`${ORIGIN}/bank/api/transactions/${id}/ask`, {
        method: "POST",
        headers: { Accept: "application/json" },
        body,
      }),
      env,
      actor: ADMIN,
      params: { transactionId: String(id) },
    });
    assertEquals(response.status, 400, String(users.slice(0, 3)));
    assertEquals(response.headers.get("X-Toast"), "ask_invalid");
    assertEquals(notifications, 0);
  }
});

Deno.test("ask: someone picked twice is asked once", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  subscribe(db, SAMUEL.userId);

  const { response, notifications } = await postAsk(env, ADMIN, id, [
    SAMUEL.userId,
    SAMUEL.userId,
  ]);

  assertEquals((await response.json() as AskAnswer).asked, [SAMUEL.userId]);
  assertEquals(notifications, 1);
});

Deno.test("ask: whom nobody may ask, nobody hears from", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const { id } = await pendingMint(env);
  subscribe(db, SELINA.userId);

  // Selina is the recipient: a party, who may not vouch
  const { response, notifications } = await postAsk(env, ADMIN, id, [
    SELINA.userId,
  ]);

  assertEquals(await response.json() as AskAnswer, {
    asked: [],
    withoutNotifications: [],
    skipped: [SELINA.userId],
  });
  assertEquals(notifications, 0);
});

Deno.test("vouch: answers with the transaction's fresh state and balances", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const before = balanceOf(db, SELINA.userId);
  const { id } = await pendingMint(env);

  const { response } = await postOn(vouch, "vouch", env, SAMUEL, id);
  const body = await response.json() as TransactionChange & {
    activated: boolean;
  };

  assertEquals(body.activated, true);
  assertEquals(body.transaction, {
    id,
    status: "active",
    vouch_count: 2,
    required_vouches: 2,
  });
  assertEquals(body.balances, [{ ...before, mps: before.mps + 40 }]);
});

Deno.test("revoke: answers with the transaction's fresh state and balances", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const before = balanceOf(db, SELINA.userId);
  const { id } = await pendingMint(env);
  await postOn(vouch, "vouch", env, SAMUEL, id);

  const { response } = await postOn(revoke, "revoke", env, ADMIN, id);
  const body = await response.json() as TransactionChange;

  assertEquals(response.status, 200);
  assertEquals(body.transaction, {
    id,
    status: "revoked",
    vouch_count: 2,
    required_vouches: 2,
  });
  assertEquals(body.balances, [before]);
});

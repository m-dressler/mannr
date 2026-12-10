/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import { BANK_USER_ID } from "@lib/common/displayName.ts";
import { assert, assertEquals, assertThrows } from "@std/assert";
import type { DatabaseSync } from "node:sqlite";
import { globalVersion, runBatch, setupDb } from "../testing/d1.ts";
import { TRANSACTION_COLUMNS } from "../transaction/view.ts";
import { UI_USER_COLUMNS, type UiUserRow } from "../user.ts";
import { formatCursor, SYNC_EPOCH } from "./cursor.ts";
import {
  type SnapshotRows,
  type SyncCounts,
  type SyncedTransaction,
  toChangedTransactionsSql,
  toChangedUsersSql,
  toChangedVouchesSql,
  toCountsSql,
  toSnapshotSql,
  toSyncPayload,
  VOUCH_COLUMNS,
} from "./payload.ts";

/** Seeded users (see `lib/d1/users.sql`) */
const ADMIN = 1;
const SAMUEL = 2;
const SELINA = 3;
/** Samuel as the viewer, at session version 0 as seeded */
const VIEWER = { userId: SAMUEL, sessionVersion: 0 };

const rows = <T>(db: DatabaseSync, sql: string) => db.prepare(sql).all() as T[];

/**
 * The columns each {@link SYNC_EPOCH} syncs per user, transaction and
 * vouch. Changing them without bumping the epoch leaves every client merging
 * changes into rows of the old shape: bump it, and add its columns here.
 */
const SYNCED_COLUMNS_OF_EPOCH: Record<
  number,
  { users: string; transactions: readonly string[]; vouches: string }
> = {
  1: {
    users: "id, first_name, last_name, mps, email, banned_at",
    transactions: [
      "id",
      "recipient_user_id",
      "delta",
      "reason",
      "transaction_type",
      "sender_user_id",
      "created_by_user_id",
      "created_at",
      "status",
      "required_vouches",
      "revoked_by_user_id",
      "revoked_at",
      "revoke_reason",
      "vouch_count",
    ],
    // The viewer's own vouches only
    vouches: "transaction_id",
  },
  2: {
    users: "id, first_name, last_name, mps, email, banned_at, roles",
    transactions: [
      "id",
      "recipient_user_id",
      "delta",
      "reason",
      "transaction_type",
      "sender_user_id",
      "created_by_user_id",
      "created_at",
      "status",
      "required_vouches",
      "revoked_by_user_id",
      "revoked_at",
      "revoke_reason",
      "vouch_count",
    ],
    vouches: "transaction_id, voucher_user_id",
  },
};

Deno.test("SYNC_EPOCH: bumped whenever the synced columns change", () => {
  assertEquals(
    {
      users: UI_USER_COLUMNS,
      transactions: TRANSACTION_COLUMNS,
      vouches: VOUCH_COLUMNS,
    },
    SYNCED_COLUMNS_OF_EPOCH[SYNC_EPOCH],
  );
});

/**
 * Reads the snapshot {@link toSnapshotSql} describes the way the handler
 * does: in one batch, i.e. one transaction. The cast claims the row shapes
 * the statements select.
 */
const snapshot = (db: DatabaseSync, viewerId: number, since: number) =>
  runBatch(
    db,
    toSnapshotSql(viewerId, since).map((sql) => ({ sql, params: [] })),
  ).map(({ results }) => results) as unknown as SnapshotRows;

/** Inserts a transaction to `recipient` with a client key, returning its id */
const insertTransaction = (db: DatabaseSync, recipient: number) =>
  Number(
    db.prepare(
      `INSERT INTO transactions (recipient_user_id, delta, reason,
         transaction_type, created_by_user_id, client_key)
       VALUES (?, 40, 'Gym', 'mint', ?, ?) RETURNING id`,
    ).get(recipient, ADMIN, crypto.randomUUID())?.id,
  );

const vouch = (db: DatabaseSync, transactionId: number, voucher: number) =>
  db.prepare(
    `INSERT INTO transaction_vouches (transaction_id, voucher_user_id)
     VALUES (?, ?)`,
  ).run(transactionId, voucher);

Deno.test("toChangedUsersSql: from 0, every user but the Bank's own", () => {
  const db = setupDb();

  const users = rows<UiUserRow>(db, toChangedUsersSql(0));

  assertEquals(users.map(({ id }) => id), [1, 2, 3, 4, 5, 6]);
});

Deno.test("toChangedUsersSql: past a version, only the users changed since", () => {
  const db = setupDb();
  const since = globalVersion(db);
  db.prepare("UPDATE users SET first_name = 'Lina' WHERE id = ?").run(SELINA);
  db.prepare("UPDATE users SET mps = mps + 1 WHERE id = 0").run();

  const users = rows<UiUserRow>(db, toChangedUsersSql(since));

  assertEquals(users.map(({ id, first_name }) => [id, first_name]), [
    [SELINA, "Lina"],
  ]);
});

Deno.test("toChangedTransactionsSql: the columns members see, never client_key", () => {
  const db = setupDb();
  const since = globalVersion(db);
  const id = insertTransaction(db, SELINA);

  const transactions = rows<SyncedTransaction>(
    db,
    toChangedTransactionsSql(since),
  );

  assertEquals(transactions.map((t) => t.id), [id]);
  assertEquals(Object.keys(transactions[0]).sort(), [
    "created_at",
    "created_by_user_id",
    "delta",
    "id",
    "reason",
    "recipient_user_id",
    "required_vouches",
    "revoke_reason",
    "revoked_at",
    "revoked_by_user_id",
    "sender_user_id",
    "status",
    "transaction_type",
    "vouch_count",
  ]);
});

Deno.test("toChangedTransactionsSql: from 0, every transaction", () => {
  const db = setupDb();

  const transactions = rows<SyncedTransaction>(db, toChangedTransactionsSql(0));

  assertEquals(transactions.map((t) => t.id), [1, 2, 3]);
});

Deno.test("toChangedVouchesSql: every member's vouches changed since, who for what", () => {
  const db = setupDb();
  const first = insertTransaction(db, SELINA);
  vouch(db, first, SAMUEL);
  const since = globalVersion(db);
  const second = insertTransaction(db, SELINA);
  vouch(db, second, SAMUEL);
  vouch(db, second, ADMIN);

  assertEquals(rows(db, toChangedVouchesSql(since)), [
    { transaction_id: second, voucher_user_id: SAMUEL },
    { transaction_id: second, voucher_user_id: ADMIN },
  ]);
  assertEquals(rows(db, toChangedVouchesSql(0)), [
    { transaction_id: first, voucher_user_id: SAMUEL },
    { transaction_id: second, voucher_user_id: SAMUEL },
    { transaction_id: second, voucher_user_id: ADMIN },
  ]);
});

Deno.test("toCountsSql: counts users but the Bank, transactions, every vouch", () => {
  const db = setupDb();
  const id = insertTransaction(db, SELINA);
  vouch(db, id, SAMUEL);
  vouch(db, id, ADMIN);

  assertEquals(rows<SyncCounts>(db, toCountsSql()), [
    { users: 6, transactions: 4, vouches: 2 },
  ]);
});

Deno.test("the statements refuse to inline anything but safe non-negative integers", () => {
  // They go to SQL as literals, as the dev server's batch() drops parameters
  assertThrows(() => toChangedUsersSql(-1), RangeError);
  assertThrows(() => toChangedTransactionsSql(1.5), RangeError);
  assertThrows(() => toChangedVouchesSql(NaN), RangeError);
  assertThrows(() => toSnapshotSql(2 ** 53, 0), RangeError);
  assertThrows(() => toSnapshotSql(SAMUEL, -1), RangeError);
});

Deno.test("toSyncPayload: the cursor names the viewer and the version read in the snapshot", () => {
  const db = setupDb();
  const since = globalVersion(db);
  insertTransaction(db, SELINA);

  const payload = toSyncPayload({
    viewer: VIEWER,
    since,
    rows: snapshot(db, SAMUEL, since),
    streakReward: 0,
  });

  assertEquals(payload.cursor, formatCursor(VIEWER, globalVersion(db)));
  assertEquals(payload.full, false);
  assertEquals(payload.viewer.userId, SAMUEL);
});

Deno.test("toSyncPayload: a full snapshot is consistent: every row it names, it holds", () => {
  const db = setupDb();
  db.prepare(
    `INSERT INTO users (id, created_at, email, first_name, last_name, referrer)
     VALUES (50, 0, 'new@example.com', 'New', 'User', ?)`,
  ).run(ADMIN);
  const welcome = insertTransaction(db, 50);
  vouch(db, welcome, SAMUEL);
  vouch(db, insertTransaction(db, SELINA), SAMUEL);

  const payload = toSyncPayload({
    viewer: VIEWER,
    since: 0,
    rows: snapshot(db, SAMUEL, 0),
    streakReward: 0,
  });

  assertEquals(payload.full, true);
  const userIds = new Set(payload.users.map(({ id }) => id));
  const named = payload.transactions.flatMap((t) => [
    t.recipient_user_id,
    t.sender_user_id,
    t.created_by_user_id,
    t.revoked_by_user_id,
  ]).filter((id): id is number => id !== null && id !== BANK_USER_ID);
  assertEquals(named.filter((id) => !userIds.has(id)), []);
  const transactionIds = new Set(payload.transactions.map(({ id }) => id));
  assert(
    payload.vouches.every(({ transaction_id, voucher_user_id }) =>
      transactionIds.has(transaction_id) && userIds.has(voucher_user_id)
    ),
  );
  assertEquals(payload.counts, {
    users: payload.users.length,
    transactions: payload.transactions.length,
    vouches: payload.vouches.length,
  });
  assertEquals(payload.counts, { users: 7, transactions: 5, vouches: 2 });
});

Deno.test("toSyncPayload: users show only their public face", () => {
  const db = setupDb();

  const { users } = toSyncPayload({
    viewer: VIEWER,
    since: 0,
    rows: snapshot(db, SAMUEL, 0),
    streakReward: 0,
  });

  assertEquals(
    users.map((user) => Object.keys(user).sort()),
    users.map(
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
});

Deno.test("toSyncPayload: users say whether they may vouch, never their roles", () => {
  const db = setupDb();
  db.prepare("UPDATE users SET roles = 3 WHERE id = ?").run(SELINA);

  const { users } = toSyncPayload({
    viewer: VIEWER,
    since: 0,
    rows: snapshot(db, SAMUEL, 0),
    streakReward: 0,
  });

  const mayVouch = Object.fromEntries(users.map((u) => [u.id, u.mayVouch]));
  assertEquals([mayVouch[SAMUEL], mayVouch[SELINA]], [true, false]);
  assert(users.every((user) => !("roles" in user)));
});

Deno.test("toSyncPayload: a streak payout becomes an event, none without", () => {
  const db = setupDb();
  const rows = snapshot(db, SAMUEL, 0);

  const paid = toSyncPayload({
    viewer: VIEWER,
    since: 0,
    rows,
    streakReward: 5,
  });
  const unpaid = toSyncPayload({
    viewer: VIEWER,
    since: 0,
    rows,
    streakReward: 0,
  });

  assertEquals(paid.events, [{ type: "streak_reward", mps: 5 }]);
  assertEquals(unpaid.events, []);
});

Deno.test("toSyncPayload: refuses a snapshot without the viewer", () => {
  const db = setupDb();
  const [version, users, transactions, vouched, counts] = snapshot(
    db,
    SAMUEL,
    0,
  );

  assertThrows(() =>
    toSyncPayload({
      viewer: VIEWER,
      since: 0,
      rows: [version, users, transactions, vouched, counts, []],
      streakReward: 0,
    })
  );
});

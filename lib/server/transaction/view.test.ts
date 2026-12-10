/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import type { DatabaseSync } from "node:sqlite";
import { runBatch, setupDb } from "../testing/d1.ts";
import {
  affectedUserIds,
  toBalancesStatement,
  toTransactionStateStatement,
  toTransactionView,
  TRANSACTION_VIEW_SQL,
  type TransactionViewRow,
} from "./view.ts";

/** Inserts a transaction straight into `db` and returns its id */
const insert = (
  db: DatabaseSync,
  values: {
    recipient: number;
    sender: number | null;
    creator: number;
    type: "mint" | "transfer";
    status?: "pending" | "active" | "revoked";
  },
): number =>
  Number(
    db.prepare(
      `INSERT INTO transactions (
         recipient_user_id, delta, reason, transaction_type, sender_user_id,
         created_by_user_id, created_at, status, required_vouches
       ) VALUES (?, 25, 'Test', ?, ?, ?, 1700000000, ?, 2)`,
    ).run(
      values.recipient,
      values.type,
      values.sender,
      values.creator,
      values.status ?? "pending",
    ).lastInsertRowid,
  );

/** The view row of transaction `id`, as {@link TRANSACTION_VIEW_SQL} reads it */
const viewRow = (db: DatabaseSync, id: number) =>
  db.prepare(`${TRANSACTION_VIEW_SQL} WHERE t.id = ?`).get(id) as
    | TransactionViewRow
    | undefined;

Deno.test("toTransactionView: names everyone involved as the history lists them", () => {
  const db = setupDb();
  const id = insert(db, {
    recipient: 3,
    sender: 2,
    creator: 2,
    type: "transfer",
  });

  const view = toTransactionView(viewRow(db, id)!, 3);

  assertEquals(view, {
    id,
    recipient_user_id: 3,
    delta: 25,
    reason: "Test",
    transaction_type: "transfer",
    sender_user_id: 2,
    created_by_user_id: 2,
    created_at: 1700000000,
    status: "pending",
    required_vouches: 2,
    revoked_by_user_id: null,
    revoked_at: null,
    revoke_reason: null,
    vouch_count: 0,
    creator_name: "Samuel",
    sender_name: "Samuel",
    recipient_name: "Selina",
    direction: "incoming",
  });
});

Deno.test("toTransactionView: the direction is the profile owner's side", () => {
  const db = setupDb();
  const id = insert(db, {
    recipient: 3,
    sender: 2,
    creator: 2,
    type: "transfer",
  });

  assertEquals(toTransactionView(viewRow(db, id)!, 2).direction, "outgoing");
});

Deno.test("toTransactionView: the Bank is named, a vanished user is unknown", () => {
  const db = setupDb();
  // Users are never deleted, so a vanished one is an id without a row
  db.exec("PRAGMA foreign_keys = OFF;");
  const id = insert(db, {
    recipient: 99,
    sender: null,
    creator: 0,
    type: "mint",
  });

  const view = toTransactionView(viewRow(db, id)!, 99);

  assertEquals(
    [view.creator_name, view.sender_name, view.recipient_name],
    ["the Bank", null, "Unknown"],
  );
});

Deno.test("toTransactionView: counts the vouches", () => {
  const db = setupDb();
  const id = insert(db, {
    recipient: 3,
    sender: null,
    creator: 1,
    type: "mint",
  });
  db.prepare(
    "INSERT INTO transaction_vouches (transaction_id, voucher_user_id) VALUES (?, ?), (?, ?)",
  ).run(id, 1, id, 2);

  assertEquals(toTransactionView(viewRow(db, id)!, 3).vouch_count, 2);
});

Deno.test("TRANSACTION_VIEW_SQL: never exposes the creator's idempotency key", () => {
  const db = setupDb();
  const id = insert(db, {
    recipient: 3,
    sender: null,
    creator: 1,
    type: "mint",
  });
  db.prepare("UPDATE transactions SET client_key = 'secret' WHERE id = ?")
    .run(id);

  assertEquals("client_key" in viewRow(db, id)!, false);
});

Deno.test("affectedUserIds: a mint moves only the recipient's balance", () => {
  // Seeded Bank mints carry a sender, which must not count
  assertEquals(
    affectedUserIds({
      transaction_type: "mint",
      recipient_user_id: 3,
      sender_user_id: 0,
    }),
    [3],
  );
});

Deno.test("affectedUserIds: a transfer moves both parties' balances", () => {
  assertEquals(
    affectedUserIds({
      transaction_type: "transfer",
      recipient_user_id: 3,
      sender_user_id: 2,
    }),
    [3, 2],
  );
});

Deno.test("toBalancesStatement: reads the balances of exactly the users named", () => {
  const db = setupDb();
  db.prepare("UPDATE users SET reserved_mps = 7 WHERE id = 2").run();

  const [{ results }] = runBatch(db, [toBalancesStatement([3, 2])]);

  assertEquals(results, [
    { userId: 2, mps: 1000, reserved_mps: 7 },
    { userId: 3, mps: 10, reserved_mps: 0 },
  ]);
});

Deno.test("toTransactionStateStatement: reads the status and vouch count", () => {
  const db = setupDb();
  const id = insert(db, {
    recipient: 3,
    sender: null,
    creator: 1,
    type: "mint",
    status: "active",
  });
  db.prepare(
    "INSERT INTO transaction_vouches (transaction_id, voucher_user_id) VALUES (?, ?)",
  ).run(id, 2);

  const [{ results }] = runBatch(db, [toTransactionStateStatement(id)]);

  assertEquals(results, [{
    id,
    status: "active",
    required_vouches: 2,
    vouch_count: 1,
  }]);
});

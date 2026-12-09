/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import type { DatabaseSync } from "node:sqlite";
import { wroteOneRow } from "../d1.ts";
import { runBatch, setupDb } from "../testing/d1.ts";
import {
  type NewTransaction,
  toCreatedTransactionStatement,
  toCreateStatements,
} from "./create.ts";
import type { TransactionViewRow } from "./view.ts";

const SENDER = 2;
const RECIPIENT = 3;
/** A minter who is neither party, so their creation counts as a vouch */
const MINTER = 1;

const transfer = (
  overrides: Partial<
    Extract<NewTransaction, { transaction_type: "transfer" }>
  > = {},
): NewTransaction => ({
  transaction_type: "transfer",
  recipient_user_id: RECIPIENT,
  sender_user_id: SENDER,
  created_by_user_id: SENDER,
  delta: 60,
  reason: "Test",
  status: "active",
  required_vouches: 0,
  client_key: "key-1",
  ...overrides,
});

const mint = (
  overrides: Partial<Extract<NewTransaction, { transaction_type: "mint" }>> =
    {},
): NewTransaction => ({
  transaction_type: "mint",
  recipient_user_id: RECIPIENT,
  sender_user_id: null,
  created_by_user_id: MINTER,
  delta: 40,
  reason: "Test",
  status: "pending",
  required_vouches: 2,
  client_key: "key-1",
  ...overrides,
});

/**
 * Runs the create batch for `transaction` and tells whether it inserted the
 * transaction, the way the handler does
 */
const create = (
  db: DatabaseSync,
  transaction: NewTransaction,
  autoVouch = false,
): boolean => {
  const { writes, insertIndex } = toCreateStatements(transaction, {
    autoVouch,
  });
  return wroteOneRow(runBatch(db, writes)[insertIndex]);
};

const balance = (db: DatabaseSync, id: number) =>
  db.prepare("SELECT mps, reserved_mps FROM users WHERE id = ?").get(id) as {
    mps: number;
    reserved_mps: number;
  };

const setBalance = (db: DatabaseSync, id: number, mps: number, reserved = 0) =>
  db.prepare("UPDATE users SET mps = ?, reserved_mps = ? WHERE id = ?")
    .run(mps, reserved, id);

/** The transactions `db` holds beyond the seeds, by idempotency key */
const created = (db: DatabaseSync) =>
  db.prepare(
    `SELECT client_key, status, delta FROM transactions
      WHERE client_key IS NOT NULL ORDER BY id`,
  ).all();

const vouchers = (db: DatabaseSync) =>
  db.prepare("SELECT voucher_user_id FROM transaction_vouches").all()
    .map((row) => row.voucher_user_id);

Deno.test("toCreateStatements: an active transfer moves the MPs and records it", () => {
  const db = setupDb();
  setBalance(db, SENDER, 100);
  setBalance(db, RECIPIENT, 10);

  assertEquals(create(db, transfer()), true);

  assertEquals(balance(db, SENDER), { mps: 40, reserved_mps: 0 });
  assertEquals(balance(db, RECIPIENT), { mps: 70, reserved_mps: 0 });
  assertEquals(created(db), [
    { client_key: "key-1", status: "active", delta: 60 },
  ]);
});

Deno.test("toCreateStatements: of two transfers of 60 from 100, exactly one goes through", () => {
  // D1 serializes batches, so racing requests run one after the other; both
  // read the balance before either ran
  const db = setupDb();
  setBalance(db, SENDER, 100);
  setBalance(db, RECIPIENT, 10);

  const outcomes = [
    create(db, transfer({ client_key: "key-1" })),
    create(db, transfer({ client_key: "key-2" })),
  ];

  assertEquals(outcomes, [true, false]);
  assertEquals(balance(db, SENDER), { mps: 40, reserved_mps: 0 });
  assertEquals(balance(db, RECIPIENT), { mps: 70, reserved_mps: 0 });
  assertEquals(created(db).length, 1);
});

Deno.test("toCreateStatements: a transfer beyond the available balance changes nothing", () => {
  const db = setupDb();
  // 100 held, but 50 reserved for a pending transfer
  setBalance(db, SENDER, 100, 50);
  setBalance(db, RECIPIENT, 10);

  assertEquals(create(db, transfer()), false);

  assertEquals(balance(db, SENDER), { mps: 100, reserved_mps: 50 });
  assertEquals(balance(db, RECIPIENT), { mps: 10, reserved_mps: 0 });
  assertEquals(created(db), []);
});

Deno.test("toCreateStatements: a pending transfer only reserves the MPs", () => {
  const db = setupDb();
  setBalance(db, SENDER, 100);

  assertEquals(create(db, transfer({ status: "pending" })), true);

  assertEquals(balance(db, SENDER), { mps: 100, reserved_mps: 60 });
  assertEquals(created(db), [
    { client_key: "key-1", status: "pending", delta: 60 },
  ]);
});

Deno.test("toCreateStatements: a transfer retried with its key moves the MPs once", () => {
  const db = setupDb();
  setBalance(db, SENDER, 200);
  setBalance(db, RECIPIENT, 10);

  assertEquals([create(db, transfer()), create(db, transfer())], [
    true,
    false,
  ]);

  assertEquals(balance(db, SENDER), { mps: 140, reserved_mps: 0 });
  assertEquals(balance(db, RECIPIENT), { mps: 70, reserved_mps: 0 });
  assertEquals(created(db).length, 1);
});

Deno.test("toCreateStatements: a pending mint is recorded without moving MPs", () => {
  const db = setupDb();
  const before = balance(db, RECIPIENT);

  assertEquals(create(db, mint()), true);

  assertEquals(balance(db, RECIPIENT), before);
  assertEquals(created(db), [
    { client_key: "key-1", status: "pending", delta: 40 },
  ]);
  assertEquals(vouchers(db), []);
});

Deno.test("toCreateStatements: a third party's mint carries their vouch", () => {
  const db = setupDb();

  assertEquals(create(db, mint(), true), true);

  assertEquals(vouchers(db), [MINTER]);
});

Deno.test("toCreateStatements: an active mint credits the recipient", () => {
  const db = setupDb();
  const before = balance(db, RECIPIENT);

  assertEquals(
    create(db, mint({ status: "active", required_vouches: 1 }), true),
    true,
  );

  assertEquals(balance(db, RECIPIENT), {
    ...before,
    mps: before.mps + 40,
  });
  assertEquals(vouchers(db), [MINTER]);
});

Deno.test("toCreateStatements: a mint retried with its key is recorded and credited once", () => {
  const db = setupDb();
  const before = balance(db, RECIPIENT);
  const active = mint({ status: "active", required_vouches: 1 });

  assertEquals([create(db, active, true), create(db, active, true)], [
    true,
    false,
  ]);

  assertEquals(balance(db, RECIPIENT).mps, before.mps + 40);
  assertEquals(created(db).length, 1);
  assertEquals(vouchers(db), [MINTER]);
});

Deno.test("toCreatedTransactionStatement: reads the creator's transaction by its key", () => {
  const db = setupDb();
  setBalance(db, SENDER, 100);
  create(db, transfer());

  const [{ results }] = runBatch(db, [
    toCreatedTransactionStatement("key-1", SENDER),
  ]);
  const [row] = results as TransactionViewRow[];

  assertEquals(results.length, 1);
  assertEquals(
    [row.status, row.delta, row.sender_first_name, row.recipient_first_name],
    ["active", 60, "Samuel", "Selina"],
  );
});

Deno.test("toCreatedTransactionStatement: someone else's key reads nothing", () => {
  const db = setupDb();
  setBalance(db, SENDER, 100);
  create(db, transfer());

  const [{ results }] = runBatch(db, [
    toCreatedTransactionStatement("key-1", RECIPIENT),
  ]);

  assertEquals(results, []);
});

Deno.test("toCreateStatements: keys are per creator, so another's same key creates anew", () => {
  const db = setupDb();
  setBalance(db, SENDER, 100);
  setBalance(db, RECIPIENT, 100);

  const outcomes = [
    create(db, transfer({ client_key: "same" })),
    // The recipient sends back with the very same key
    create(
      db,
      transfer({
        client_key: "same",
        sender_user_id: RECIPIENT,
        recipient_user_id: SENDER,
        created_by_user_id: RECIPIENT,
      }),
    ),
    create(db, mint({ client_key: "same" })),
  ];

  assertEquals(outcomes, [true, true, true]);
  assertEquals(created(db).length, 3);
  assertEquals(balance(db, SENDER).mps, 100);
  assertEquals(balance(db, RECIPIENT).mps, 100);
});

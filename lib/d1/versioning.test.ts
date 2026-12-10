/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { wroteOneRow } from "../server/d1.ts";
import { toStreakStatements } from "../server/streak.ts";
import {
  assertVersionedWrite,
  type Changed,
  changedSince,
  fakeD1,
  globalVersion,
  maxRowVersion,
  runBatch,
  SCHEMA_SQL,
  setupDb,
} from "../server/testing/d1.ts";
import { toActivationStatements } from "../server/transaction/activate.ts";
import {
  type NewTransaction,
  toCreateStatements,
} from "../server/transaction/create.ts";
import { toRevocationStatements } from "../server/transaction/revoke.ts";
import { vouchTransaction } from "../server/transaction/vouch.ts";
import migrationSql from "./migrations/2026-12-11-add-sync-versions.sql" with {
  type: "text",
};

/** The synced tables, i.e. those whose rows carry a `version` */
const SYNCED_TABLES = ["users", "transactions", "transaction_vouches"] as const;

/** Seeded users (see `users.sql`): Samuel sends, Selina receives */
const SAMUEL = 2;
const SELINA = 3;
const HOUR = 3_600_000;
const T = Date.UTC(2026, 9, 7, 20);

const NOTHING: Changed = {
  users: [],
  transactions: [],
  transaction_vouches: [],
};

/** The names of `table`'s columns, in order */
const columnsOf = (db: DatabaseSync, table: string) =>
  db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table)
    .map(({ name }) => String(name));

/** The version of row `id` of `table` */
const versionOf = (db: DatabaseSync, table: string, id: number) =>
  Number(
    db.prepare(`SELECT version FROM ${table} WHERE id = ?`).get(id)?.version,
  );

/** Inserts a transaction straight into `db` and returns its id */
const insertTransaction = (
  db: DatabaseSync,
  values: {
    type: "mint" | "transfer";
    status: "pending" | "active";
    sender?: number;
    delta?: number;
  },
): number =>
  Number(
    db.prepare(
      `INSERT INTO transactions (
         recipient_user_id, delta, reason, transaction_type, sender_user_id,
         created_by_user_id, status, required_vouches
       ) VALUES (?, ?, 'Test', ?, ?, 1, ?, 2)`,
    ).run(
      SELINA,
      values.delta ?? 10,
      values.type,
      values.sender ?? null,
      values.status,
    ).lastInsertRowid,
  );

const insertVouch = (
  db: DatabaseSync,
  transactionId: number,
  voucher: number,
) =>
  Number(
    db.prepare(
      "INSERT INTO transaction_vouches (transaction_id, voucher_user_id) VALUES (?, ?)",
    ).run(transactionId, voucher).lastInsertRowid,
  );

const vouchCountOf = (db: DatabaseSync, transactionId: number) =>
  Number(
    db.prepare("SELECT vouch_count FROM transactions WHERE id = ?")
      .get(transactionId)?.vouch_count,
  );

// The fresh setup

Deno.test("fresh setup: the seeds are stamped at 1, so syncing from 0 fetches them all", () => {
  const db = setupDb();

  assertEquals(globalVersion(db), 1);
  assertEquals(maxRowVersion(db), 1);
  assertEquals(changedSince(db, 0), {
    users: [0, 1, 2, 3, 4, 5, 6],
    transactions: [1, 2, 3],
    transaction_vouches: [],
  });
});

Deno.test("fresh setup: running it again resets the database", () => {
  // As `cat lib/d1/*.sql | sqlite3 …` does: the CLI leaves foreign keys off
  const db = new DatabaseSync(":memory:", {
    enableForeignKeyConstraints: false,
  });
  db.exec(SCHEMA_SQL);
  db.prepare("UPDATE users SET mps = 1 WHERE id = ?").run(SAMUEL);

  db.exec(SCHEMA_SQL);

  assertEquals(globalVersion(db), 1);
  assertEquals(maxRowVersion(db), 1);
});

// The triggers

Deno.test("insert: bumps the global version by one and stamps the row with it", () => {
  const db = setupDb();
  const before = globalVersion(db);

  const id = insertTransaction(db, { type: "mint", status: "pending" });

  assertEquals(globalVersion(db), before + 1);
  assertEquals(versionOf(db, "transactions", id), before + 1);
});

Deno.test("insert: a new user is stamped too, and RETURNING still answers", () => {
  const db = setupDb();
  const before = globalVersion(db);

  const created = db.prepare(
    `INSERT INTO users (created_at, email, first_name, last_name, roles, referrer)
     VALUES (1, 'new@example.com', 'New', 'User', 1, 1)
     RETURNING id, session_version`,
  ).get();

  assertEquals(created, { id: 7, session_version: 0 });
  assertEquals(globalVersion(db), before + 1);
  assertEquals(versionOf(db, "users", 7), before + 1);
});

Deno.test("update: bumps the global version by one and stamps the row with it", () => {
  const db = setupDb();
  const before = globalVersion(db);

  db.prepare("UPDATE users SET mps = 5 WHERE id = ?").run(SELINA);

  assertEquals(globalVersion(db), before + 1);
  assertEquals(versionOf(db, "users", SELINA), before + 1);
  assertEquals(changedSince(db, before), { ...NOTHING, users: [SELINA] });
});

Deno.test("update: writing any column but `version` stamps the row", () => {
  const db = setupDb();
  for (const table of ["users", "transactions"]) {
    for (const column of columnsOf(db, table).filter((c) => c !== "version")) {
      const before = globalVersion(db);

      db.exec(`UPDATE ${table} SET ${column} = ${column} WHERE id = 1`);

      assertEquals(
        [table, column, globalVersion(db), versionOf(db, table, 1)],
        [table, column, before + 1, before + 1],
      );
    }
  }
});

Deno.test("update: each row of a multi-row update gets its own version", () => {
  const db = setupDb();
  const before = globalVersion(db);

  db.exec("UPDATE transactions SET reason = reason");

  assertEquals(globalVersion(db), before + 3);
  assertEquals(
    [1, 2, 3].map((id) => versionOf(db, "transactions", id)).sort((a, b) =>
      a - b
    ),
    [before + 1, before + 2, before + 3],
  );
});

Deno.test("update: a column added later is versioned without touching the triggers", () => {
  const db = setupDb();
  for (const table of ["users", "transactions"]) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN later TEXT`);
    const before = globalVersion(db);

    db.exec(`UPDATE ${table} SET later = 'x' WHERE id = 1`);

    assertEquals(
      [table, globalVersion(db), versionOf(db, table, 1)],
      [table, before + 1, before + 1],
    );
  }
});

Deno.test("update: stamping doesn't loop, even with recursive triggers on", () => {
  const db = setupDb();
  db.exec("PRAGMA recursive_triggers = ON");
  const before = globalVersion(db);

  db.exec("UPDATE users SET mps = mps + 1 WHERE id = 1");
  db.exec("UPDATE transactions SET reason = reason");
  const vouchId = insertVouch(db, 1, SAMUEL);

  // 1 user, 3 transactions, then a vouch and its transaction once more
  assertEquals(globalVersion(db), before + 1 + 3 + 2);
  assertEquals(changedSince(db, before), {
    users: [1],
    transactions: [1, 2, 3],
    transaction_vouches: [vouchId],
  });
  assertEquals(globalVersion(db), maxRowVersion(db));
});

Deno.test("update: a statement matching no row bumps nothing", () => {
  const db = setupDb();
  const before = globalVersion(db);

  db.exec("UPDATE users SET mps = 0 WHERE id = 999");

  assertEquals(globalVersion(db), before);
});

Deno.test("vouch: counts towards its transaction, which is stamped after the vouch", () => {
  const db = setupDb();
  const id = insertTransaction(db, { type: "mint", status: "pending" });
  const before = globalVersion(db);

  const vouchId = insertVouch(db, id, SAMUEL);

  assertEquals(vouchCountOf(db, id), 1);
  assertEquals(changedSince(db, before), {
    ...NOTHING,
    transactions: [id],
    transaction_vouches: [vouchId],
  });
  assert(
    versionOf(db, "transactions", id) >
      versionOf(db, "transaction_vouches", vouchId),
  );
  assertEquals(globalVersion(db), maxRowVersion(db));
});

Deno.test("vouch: the count is the number of the transaction's vouches", () => {
  const db = setupDb();
  const id = insertTransaction(db, { type: "mint", status: "pending" });
  const other = insertTransaction(db, { type: "mint", status: "pending" });

  insertVouch(db, id, 1);
  insertVouch(db, id, SAMUEL);
  insertVouch(db, other, 1);

  assertEquals([vouchCountOf(db, id), vouchCountOf(db, other)], [2, 1]);
});

Deno.test("vouch: a duplicate fails and leaves the count and versions alone", () => {
  const db = setupDb();
  const id = insertTransaction(db, { type: "mint", status: "pending" });
  insertVouch(db, id, SAMUEL);
  const before = globalVersion(db);

  assertThrows(() => insertVouch(db, id, SAMUEL), Error, "UNIQUE");

  assertEquals(vouchCountOf(db, id), 1);
  assertEquals(globalVersion(db), before);
});

Deno.test("vouch: vouches are append-only", () => {
  const db = setupDb();
  const id = insertVouch(db, 1, SAMUEL);
  const before = globalVersion(db);

  for (const change of ["vouched_at = 42", "transaction_id = 2"]) {
    assertThrows(
      () =>
        db.exec(`UPDATE transaction_vouches SET ${change} WHERE id = ${id}`),
      Error,
      "never updated",
    );
  }
  assertEquals([vouchCountOf(db, 1), vouchCountOf(db, 2)], [1, 0]);
  assertEquals(globalVersion(db), before);
});

Deno.test("delete: synced rows can't be deleted", () => {
  const db = setupDb();
  insertVouch(db, 1, SAMUEL);
  const before = globalVersion(db);

  for (const table of SYNCED_TABLES) {
    assertThrows(
      () => db.exec(`DELETE FROM ${table} WHERE id = 1`),
      Error,
      "never deleted",
    );
    assertEquals(
      Number(
        db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE id = 1`).get()?.n,
      ),
      1,
    );
  }
  assertEquals(globalVersion(db), before);
});

// The write paths

const transfer = (status: "pending" | "active"): NewTransaction => ({
  recipient_user_id: SELINA,
  sender_user_id: SAMUEL,
  transaction_type: "transfer",
  delta: 10,
  reason: "Test",
  created_by_user_id: SAMUEL,
  status,
  required_vouches: 0,
  client_key: "key",
});

Deno.test("write path: creating an active transfer stamps it and both balances", async () => {
  const db = setupDb();
  const { writes } = toCreateStatements(transfer("active"), {
    autoVouch: false,
  });

  await assertVersionedWrite(db, () => runBatch(db, writes), {
    users: [SAMUEL, SELINA],
    transactions: [4],
  });
});

Deno.test("write path: creating a pending transfer stamps it and the sender's reservation", async () => {
  const db = setupDb();
  const { writes } = toCreateStatements(transfer("pending"), {
    autoVouch: false,
  });

  await assertVersionedWrite(db, () => runBatch(db, writes), {
    users: [SAMUEL],
    transactions: [4],
  });
});

Deno.test("write path: creating a pending mint with the creator's vouch stamps both", async () => {
  const db = setupDb();
  const { writes } = toCreateStatements({
    recipient_user_id: SELINA,
    sender_user_id: null,
    transaction_type: "mint",
    delta: 5,
    reason: "Test",
    created_by_user_id: 1,
    status: "pending",
    required_vouches: 2,
    client_key: "key",
  }, { autoVouch: true });

  await assertVersionedWrite(db, () => runBatch(db, writes), {
    transactions: [4],
    transaction_vouches: [1],
  });
  assertEquals(vouchCountOf(db, 4), 1);
});

Deno.test("write path: a decided statement returns its one row, and the chain after it still applies", () => {
  const db = setupDb();
  const { writes, insertIndex } = toCreateStatements(
    { ...transfer("active"), required_vouches: 1 },
    { autoVouch: true },
  );

  const results = runBatch(db, writes);

  // D1 counts trigger writes in `meta.changes`; `RETURNING` rows don't
  assert(results[insertIndex].meta.changes > 1);
  assertEquals(wroteOneRow(results[insertIndex]), true);
  // The vouch, debit and credit after it each still saw `changes() = 1`
  assertEquals(vouchCountOf(db, 4), 1);
  assertEquals(
    db.prepare("SELECT id, mps, reserved_mps FROM users WHERE id IN (2, 3)")
      .all().map(({ mps, reserved_mps }) => [mps, reserved_mps]),
    [[990, 0], [20, 0]],
  );
});

Deno.test("write path: a retried create changes and bumps nothing", async () => {
  const db = setupDb();
  const { writes } = toCreateStatements(transfer("active"), {
    autoVouch: false,
  });
  runBatch(db, writes);
  const before = globalVersion(db);

  await assertVersionedWrite(db, () => runBatch(db, writes), {});
  assertEquals(globalVersion(db), before);
});

Deno.test("write path: activating a transfer stamps it and both balances", async () => {
  const db = setupDb();
  const id = insertTransaction(db, {
    type: "transfer",
    status: "pending",
    sender: SAMUEL,
  });
  db.prepare("UPDATE users SET reserved_mps = 10 WHERE id = ?").run(SAMUEL);
  const statements = toActivationStatements({
    id,
    transaction_type: "transfer",
    delta: 10,
    recipient_user_id: SELINA,
    sender_user_id: SAMUEL,
  });

  await assertVersionedWrite(db, () => runBatch(db, statements), {
    users: [SAMUEL, SELINA],
    transactions: [id],
  });
});

Deno.test("write path: revoking an active mint stamps it and the recipient", async () => {
  const db = setupDb();
  const id = insertTransaction(db, { type: "mint", status: "active" });
  const statements = toRevocationStatements(
    {
      id,
      transaction_type: "mint",
      delta: 10,
      recipient_user_id: SELINA,
      sender_user_id: null,
      status: "active",
    },
    1,
    1_760_000_000,
    "Test",
  );

  await assertVersionedWrite(db, () => runBatch(db, statements), {
    users: [SELINA],
    transactions: [id],
  });
});

Deno.test("write path: revoking a pending transfer stamps it and the sender", async () => {
  const db = setupDb();
  const id = insertTransaction(db, {
    type: "transfer",
    status: "pending",
    sender: SAMUEL,
  });
  db.prepare("UPDATE users SET reserved_mps = 10 WHERE id = ?").run(SAMUEL);
  const statements = toRevocationStatements(
    {
      id,
      transaction_type: "transfer",
      delta: 10,
      recipient_user_id: SELINA,
      sender_user_id: SAMUEL,
      status: "pending",
    },
    1,
    1_760_000_000,
    null,
  );

  await assertVersionedWrite(db, () => runBatch(db, statements), {
    users: [SAMUEL],
    transactions: [id],
  });
});

Deno.test("write path: vouching stamps the vouch and its transaction", async () => {
  const db = setupDb();
  const id = insertTransaction(db, { type: "mint", status: "pending" });

  await assertVersionedWrite(
    db,
    () => vouchTransaction(fakeD1(db) as unknown as D1Database, id, SAMUEL),
    { transactions: [id], transaction_vouches: [1] },
  );
});

Deno.test("write path: a streak payout stamps the user and the mint", async () => {
  const db = setupDb();
  db.prepare("UPDATE users SET streak_days = 6, streak_at = ? WHERE id = ?")
    .run(T, SAMUEL);
  const statements = toStreakStatements(
    SAMUEL,
    { days: 6, at: T },
    { days: 7, at: T + 25 * HOUR },
    20,
  );

  await assertVersionedWrite(db, () => runBatch(db, statements), {
    users: [SAMUEL],
    transactions: [4],
  });
});

Deno.test("write path: a streak day without payout stamps the user", async () => {
  const db = setupDb();
  db.prepare("UPDATE users SET streak_days = 1, streak_at = ? WHERE id = ?")
    .run(T, SAMUEL);
  const statements = toStreakStatements(
    SAMUEL,
    { days: 1, at: T },
    { days: 2, at: T + 25 * HOUR },
    0,
  );

  await assertVersionedWrite(db, () => runBatch(db, statements), {
    users: [SAMUEL],
  });
});

// The migration

/**
 * A database as it was before the migration: the fresh setup minus what the
 * migration adds, i.e. the triggers, `bank_meta` and the `version` and
 * `vouch_count` columns with their indexes. Holds transaction 4 with two
 * vouches and transaction 5 with one.
 */
const preMigrationDb = () => {
  const db = setupDb();
  const triggers = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'trigger'",
  ).all();
  for (const { name } of triggers) db.exec(`DROP TRIGGER ${name}`);
  db.exec(`
    DROP TABLE bank_meta;
    DROP INDEX idx_users_version;
    DROP INDEX idx_transactions_version;
    DROP INDEX idx_vouches_version;
    ALTER TABLE users DROP COLUMN version;
    ALTER TABLE transactions DROP COLUMN version;
    ALTER TABLE transactions DROP COLUMN vouch_count;
    ALTER TABLE transaction_vouches DROP COLUMN version;
  `);
  const four = insertTransaction(db, { type: "mint", status: "pending" });
  const five = insertTransaction(db, { type: "mint", status: "pending" });
  insertVouch(db, four, 1);
  insertVouch(db, four, SAMUEL);
  insertVouch(db, five, 1);
  return db;
};

/**
 * What of `db`'s schema the fresh setup and the migration must agree on:
 * each table's columns, and the SQL of every index and trigger
 */
const schemaOf = (db: DatabaseSync) => ({
  columns: Object.fromEntries(
    [...SYNCED_TABLES, "bank_meta", "push_subscriptions"].map((table) => [
      table,
      db.prepare(
        `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`,
      ).all(table),
    ]),
  ),
  objects: db.prepare(
    `SELECT type, name, sql FROM sqlite_master
      WHERE type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY name`,
  ).all().map(({ type, name, sql }) => ({
    type,
    name,
    sql: String(sql).replace(/IF NOT EXISTS /i, "").replace(/\s+/g, " "),
  })),
});

Deno.test("migration: stamps existing rows at 1 and counts existing vouches", () => {
  const db = preMigrationDb();

  db.exec(migrationSql);

  assertEquals(globalVersion(db), 1);
  assertEquals(changedSince(db, 0), {
    users: [0, 1, 2, 3, 4, 5, 6],
    transactions: [1, 2, 3, 4, 5],
    transaction_vouches: [1, 2, 3],
  });
  assertEquals(changedSince(db, 1), NOTHING);
  assertEquals([1, 2, 3, 4, 5].map((id) => vouchCountOf(db, id)), [
    0,
    0,
    0,
    2,
    1,
  ]);
});

Deno.test("migration: leaves the schema the fresh setup builds", () => {
  const db = preMigrationDb();

  db.exec(migrationSql);

  assertEquals(schemaOf(db), schemaOf(setupDb()));
});

Deno.test("migration: later writes are versioned", () => {
  const db = preMigrationDb();
  db.exec(migrationSql);

  const vouchId = insertVouch(db, 5, SAMUEL);

  assertEquals(vouchCountOf(db, 5), 2);
  assertEquals(changedSince(db, 1), {
    ...NOTHING,
    transactions: [5],
    transaction_vouches: [vouchId],
  });
});

Deno.test("migration: a second run fails on its first write, changing nothing", () => {
  // D1 rolls a failed file back, but a second run must fail before anything
  // else could happen: the backfill would restamp every row
  const db = preMigrationDb();
  db.exec(migrationSql);
  const schema = schemaOf(db);
  const versions = changedSince(db, 0);

  assertThrows(
    () => db.exec(migrationSql),
    Error,
    "UNIQUE constraint failed: bank_meta.id",
  );

  assertEquals(globalVersion(db), 1);
  assertEquals(changedSince(db, 0), versions);
  assertEquals(changedSince(db, 1), NOTHING);
  assertEquals(schemaOf(db), schema);
});

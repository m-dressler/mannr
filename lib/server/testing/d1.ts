/// <reference lib="deno.ns" />
/**
 * Test doubles for D1 over in-memory `node:sqlite`, for tests that run
 * statements-as-data or whole handlers against the real schema.
 *
 * @module
 */
import { assert, assertEquals } from "@std/assert";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import pushSubscriptionsSql from "../../d1/push_subscriptions.sql" with {
  type: "text",
};
import transactionVouchesSql from "../../d1/transaction_vouches.sql" with {
  type: "text",
};
import transactionsSql from "../../d1/transactions.sql" with { type: "text" };
import usersSql from "../../d1/users.sql" with { type: "text" };
import versioningSql from "../../d1/versioning.sql" with { type: "text" };

/**
 * The fresh-setup schema of `lib/d1`, seeds included. Seeded tables come
 * before the tables whose seeds reference them, so it also runs with foreign
 * keys on, and the versioning that spans the tables comes last.
 */
export const SCHEMA_SQL = [
  usersSql,
  transactionsSql,
  transactionVouchesSql,
  pushSubscriptionsSql,
  versioningSql,
].join("\n");

/** A fresh in-memory copy of the D1 schema, seeds included */
export const setupDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  // D1 enforces foreign keys by default
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA_SQL);
  return db;
};

/**
 * The global version of synced data in `db`: `bank_meta.version`, which
 * every insert or update of a synced row bumps (see `lib/d1/versioning.sql`)
 */
export const globalVersion = (db: DatabaseSync): number =>
  Number(
    db.prepare("SELECT version FROM bank_meta WHERE id = 1").get()?.version,
  );

/** The highest `version` any synced row carries, 0 if none */
export const maxRowVersion = (db: DatabaseSync): number =>
  Number(
    db.prepare(
      `SELECT MAX(version) AS max FROM (
         SELECT version FROM users
         UNION ALL SELECT version FROM transactions
         UNION ALL SELECT version FROM transaction_vouches)`,
    ).get()?.max ?? 0,
  );

/**
 * The ids of the synced rows, per table and ascending, that changed after
 * global version `since`: what a client synced up to `since` must fetch
 */
export const changedSince = (db: DatabaseSync, since: number): Changed => {
  const ids = (table: string) =>
    db.prepare(`SELECT id FROM ${table} WHERE version > ? ORDER BY id`)
      .all(since).map(({ id }) => Number(id));
  return {
    users: ids("users"),
    transactions: ids("transactions"),
    transaction_vouches: ids("transaction_vouches"),
  };
};

/** The ids of synced rows, per table, as {@link changedSince} lists them */
export type Changed = {
  users: number[];
  transactions: number[];
  transaction_vouches: number[];
};

/**
 * Runs `write` against `db` and asserts that exactly the `expected` rows
 * (none for a table left out) changed past the global version before it,
 * and that the global version still covers every row's.
 */
export const assertVersionedWrite = async (
  db: DatabaseSync,
  write: () => unknown,
  expected: Partial<Changed>,
): Promise<void> => {
  const before = globalVersion(db);
  await write();
  assertEquals(changedSince(db, before), {
    users: [],
    transactions: [],
    transaction_vouches: [],
    ...expected,
  });
  assert(globalVersion(db) >= maxRowVersion(db));
};

/** What one statement of a batch yields, shaped like D1's `D1Result` */
export type BatchResult = {
  success: true;
  results: Record<string, SQLInputValue>[];
  meta: { changes: number };
};

/** The rows `db` has written since it opened, triggers' writes included */
const totalChanges = (db: DatabaseSync) =>
  Number(db.prepare("SELECT total_changes() AS n").get()?.n);

/**
 * Runs one statement, yielding the rows it returns (a read's, or a write's
 * `RETURNING`) and, like D1, the rows it wrote as `meta.changes`. As in
 * Miniflare's D1, that count includes what triggers wrote, so a versioned
 * write counts more than its one row: decide on `RETURNING` rows instead.
 */
const execute = (
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[],
): BatchResult => {
  const before = totalChanges(db);
  const results = db.prepare(sql).all(...params);
  return {
    success: true,
    results,
    meta: { changes: totalChanges(db) - before },
  };
};

/**
 * Runs statements (such as `Statement`s) the way D1's `batch()` does: in order, in one transaction
 * that an error rolls back whole.
 */
export const runBatch = (
  db: DatabaseSync,
  statements: ReadonlyArray<{ sql: string; params: SQLInputValue[] }>,
): BatchResult[] => {
  db.exec("BEGIN");
  try {
    const results = statements.map(({ sql, params }) =>
      execute(db, sql, params)
    );
    db.exec("COMMIT");
    return results;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};

/**
 * A D1 binding over `db`. It covers only `prepare(…).bind(…)` with
 * `first()`, `all()` or `run()`, and `batch()`; callers cast it to
 * `D1Database`, so a handler calling more fails with a `TypeError`.
 */
export const fakeD1 = (db: DatabaseSync) => {
  type FakeStatement = {
    sql: string;
    params: SQLInputValue[];
    bind: (...values: SQLInputValue[]) => FakeStatement;
    first: () => Promise<Record<string, SQLInputValue> | null>;
    all: () => Promise<BatchResult>;
    run: () => Promise<BatchResult>;
  };
  /** Like D1, failures reject rather than throw */
  const later = <T>(fn: () => T) => new Promise<T>((resolve) => resolve(fn()));
  const statement = (sql: string, params: SQLInputValue[]): FakeStatement => ({
    sql,
    params,
    bind: (...values) => statement(sql, values),
    first: () => later(() => db.prepare(sql).get(...params) ?? null),
    all: () => later(() => execute(db, sql, params)),
    run: () => later(() => execute(db, sql, params)),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: (statements: FakeStatement[]) =>
      later(() => runBatch(db, statements)),
  };
};

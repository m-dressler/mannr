/// <reference lib="deno.ns" />
/**
 * Test doubles for D1 over in-memory `node:sqlite`, for tests that run
 * statements-as-data or whole handlers against the real schema.
 *
 * @module
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import pushSubscriptionsSql from "../../d1/push_subscriptions.sql" with {
  type: "text",
};
import transactionVouchesSql from "../../d1/transaction_vouches.sql" with {
  type: "text",
};
import transactionsSql from "../../d1/transactions.sql" with { type: "text" };
import usersSql from "../../d1/users.sql" with { type: "text" };

/** A fresh in-memory copy of the D1 schema, seeds included */
export const setupDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  // D1 enforces foreign keys by default
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(usersSql);
  db.exec(transactionsSql);
  db.exec(transactionVouchesSql);
  db.exec(pushSubscriptionsSql);
  return db;
};

/** What one statement of a batch yields, shaped like D1's `D1Result` */
export type BatchResult = {
  success: true;
  results: Record<string, SQLInputValue>[];
  meta: { changes: number };
};

const isRead = (sql: string) => /^\s*SELECT\b/i.test(sql);

/** Runs one statement: a read yields its rows, a write its change count */
const execute = (
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[],
): BatchResult =>
  isRead(sql)
    ? {
      success: true,
      results: db.prepare(sql).all(...params),
      meta: { changes: 0 },
    }
    : {
      success: true,
      results: [],
      meta: { changes: Number(db.prepare(sql).run(...params).changes) },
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

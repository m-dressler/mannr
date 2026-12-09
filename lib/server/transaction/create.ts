import type { Statement } from "../streak.ts";
import { TRANSACTION_VIEW_SQL } from "./view.ts";

/**
 * Who a new transaction moves MPs between, and how many: `delta` is what
 * the recipient gains. A transfer always has a sender, a mint never.
 */
export type TransactionParties =
  & Pick<Transaction, "recipient_user_id" | "delta">
  & (
    | { transaction_type: "transfer"; sender_user_id: number }
    | { transaction_type: "mint"; sender_user_id: null }
  );

/**
 * A transaction about to be created, as the create handler decided it.
 * `client_key` makes creating it idempotent: see {@link toCreateStatements}.
 */
export type NewTransaction =
  & TransactionParties
  & Pick<Transaction, "reason" | "created_by_user_id">
  & {
    status: "pending" | "active";
    required_vouches: number;
    client_key: string;
  };

/**
 * The creator bound next has no transaction with the key bound after it
 * yet. Keys are per creator, so another user's identical key doesn't count.
 */
const KEY_IS_NEW = `NOT EXISTS (SELECT 1 FROM transactions
                     WHERE created_by_user_id = ? AND client_key = ?)`;

/**
 * The writes that create `transaction`, meant to run as one D1 batch, i.e.
 * one transaction, and the index of the `INSERT` among them: it returns a
 * row (see `wroteOneRow`) only if this batch created the transaction.
 *
 * A transfer first reserves its MPs, but only if the sender's available
 * balance (`mps - reserved_mps`) covers them; a mint is inserted outright.
 * Either happens only while the creator has no transaction with
 * `client_key`, and every
 * later statement only applies if the one before it changed a row. So of
 * transfers racing for the same MPs, only those the balance covers go
 * through, and a retry with the same key changes nothing.
 *
 * With `autoVouch`, the creator's vouch is recorded too: see the create
 * handler for when their creating it counts as one. An active transaction's
 * MPs move right away, as `toActivationStatements` would move them.
 */
export const toCreateStatements = (
  transaction: NewTransaction,
  { autoVouch }: { autoVouch: boolean },
): { writes: Statement[]; insertIndex: number } => {
  const {
    recipient_user_id: recipient,
    sender_user_id: sender,
    delta,
    client_key: key,
    created_by_user_id: creator,
  } = transaction;
  const values = [
    recipient,
    delta,
    transaction.reason,
    transaction.transaction_type,
    sender,
    creator,
    transaction.status,
    transaction.required_vouches,
    key,
  ];
  const columns = `recipient_user_id, delta, reason, transaction_type,
    sender_user_id, created_by_user_id, status, required_vouches, client_key`;

  // `changes()` is the row count of the previous statement in the batch
  const reserve: Statement[] = sender === null ? [] : [{
    sql: `UPDATE users SET reserved_mps = reserved_mps + ?
           WHERE id = ? AND mps - reserved_mps >= ? AND ${KEY_IS_NEW}`,
    params: [delta, sender, delta, creator, key],
  }];
  const insert: Statement = sender === null
    ? {
      sql: `INSERT INTO transactions (${columns})
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${KEY_IS_NEW}
            RETURNING id`,
      params: [...values, creator, key],
    }
    : {
      sql: `INSERT INTO transactions (${columns})
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1
            RETURNING id`,
      params: values,
    };
  const vouch: Statement[] = autoVouch
    ? [{
      sql: `INSERT INTO transaction_vouches (transaction_id, voucher_user_id)
            SELECT id, ? FROM transactions
             WHERE created_by_user_id = ? AND client_key = ?
               AND changes() = 1`,
      params: [creator, creator, key],
    }]
    : [];
  const debit: Statement[] = sender === null ? [] : [{
    sql: `UPDATE users SET mps = mps - ?, reserved_mps = reserved_mps - ?
           WHERE id = ? AND changes() = 1`,
    params: [delta, delta, sender],
  }];
  const credit: Statement = {
    sql: "UPDATE users SET mps = mps + ? WHERE id = ? AND changes() = 1",
    params: [delta, recipient],
  };
  const apply = transaction.status === "active" ? [...debit, credit] : [];

  return {
    writes: [...reserve, insert, ...vouch, ...apply],
    insertIndex: reserve.length,
  };
};

/**
 * Reads the `TransactionViewRow` of the transaction `creatorId` created
 * with `clientKey`, if any. Scoped to the creator, so nobody can fetch a
 * transaction by guessing someone else's key.
 */
export const toCreatedTransactionStatement = (
  clientKey: string,
  creatorId: number,
): Statement => ({
  sql: `${TRANSACTION_VIEW_SQL}
         WHERE t.client_key = ? AND t.created_by_user_id = ?`,
  params: [clientKey, creatorId],
});

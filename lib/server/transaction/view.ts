import { displayName } from "@lib/common/displayName.ts";
import {
  getTransactionDirection,
  type TransactionDirection,
} from "@lib/common/transactionDirection.ts";
import type { Statement } from "../streak.ts";

/**
 * The `transactions` columns every member may see: those of
 * {@link Transaction} and the vouch count, never `client_key`, which only
 * its creator knows
 */
export const TRANSACTION_COLUMNS = [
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
] as const satisfies ReadonlyArray<
  keyof Transaction | "vouch_count"
>;

/**
 * Selects transactions (as `t`) the way members see them: the
 * {@link TRANSACTION_COLUMNS} and the first names of everyone involved.
 * Append a `WHERE`.
 */
export const TRANSACTION_VIEW_SQL = `
  SELECT ${TRANSACTION_COLUMNS.map((column) => `t.${column}`).join(", ")},
         creator.first_name AS creator_first_name,
         sender.first_name AS sender_first_name,
         recipient.first_name AS recipient_first_name
    FROM transactions t
    LEFT JOIN users creator ON creator.id = t.created_by_user_id
    LEFT JOIN users sender ON sender.id = t.sender_user_id
    LEFT JOIN users recipient ON recipient.id = t.recipient_user_id`;

/** A row of {@link TRANSACTION_VIEW_SQL}; a name is `null` if its user is gone */
export type TransactionViewRow = Transaction & {
  vouch_count: number;
  creator_first_name: string | null;
  sender_first_name: string | null;
  recipient_first_name: string | null;
};

/**
 * A transaction as a user's history lists it: named parties (see
 * {@link displayName}) and the side the profile owner is on.
 */
export type TransactionView = Transaction & {
  vouch_count: number;
  creator_name: string;
  /** `null` for mints and transfers whose sender is gone */
  sender_name: string | null;
  recipient_name: string;
  direction: TransactionDirection;
};

/** A user's balance right after a write, for the UI to show as-is */
export type Balance = { userId: number; mps: number; reserved_mps: number };

/** What a vouch or revocation changes about a transaction */
export type TransactionState =
  & Pick<Transaction, "id" | "status" | "required_vouches">
  & { vouch_count: number };

/**
 * What a vouch or revocation answers besides its outcome: the transaction's
 * fresh state and the fresh balances of the users it moves MPs of
 */
export type TransactionChange = {
  transaction: TransactionState;
  balances: Balance[];
};

/**
 * The {@link TransactionView} of `row` for the history of `profileUserId`.
 * A missing creator or recipient is named "Unknown".
 */
export const toTransactionView = (
  {
    creator_first_name,
    sender_first_name,
    recipient_first_name,
    ...transaction
  }: TransactionViewRow,
  profileUserId: number,
): TransactionView => ({
  ...transaction,
  creator_name: (creator_first_name !== null &&
    displayName({
      id: transaction.created_by_user_id,
      first_name: creator_first_name,
    })) || "Unknown",
  sender_name: transaction.sender_user_id !== null && sender_first_name !== null
    ? displayName({
      id: transaction.sender_user_id,
      first_name: sender_first_name,
    })
    : null,
  recipient_name: (recipient_first_name !== null &&
    displayName({
      id: transaction.recipient_user_id,
      first_name: recipient_first_name,
    })) || "Unknown",
  direction: getTransactionDirection(transaction, profileUserId),
});

/**
 * The users whose balance `transaction` moves: the recipient, and for a
 * transfer the sender. Recipient first.
 */
export const affectedUserIds = (
  transaction: Pick<
    Transaction,
    "transaction_type" | "recipient_user_id" | "sender_user_id"
  >,
): number[] =>
  transaction.transaction_type === "transfer" &&
    transaction.sender_user_id !== null
    ? [transaction.recipient_user_id, transaction.sender_user_id]
    : [transaction.recipient_user_id];

/** Reads the {@link Balance}s of `userIds`, ordered by id */
export const toBalancesStatement = (userIds: number[]): Statement => ({
  sql: `SELECT id AS userId, mps, reserved_mps FROM users
         WHERE id IN (${userIds.map(() => "?").join(", ")}) ORDER BY id`,
  params: userIds,
});

/** Reads the {@link TransactionState} of transaction `id` */
export const toTransactionStateStatement = (id: number): Statement => ({
  sql: `SELECT id, status, required_vouches, vouch_count
          FROM transactions WHERE id = ?`,
  params: [id],
});

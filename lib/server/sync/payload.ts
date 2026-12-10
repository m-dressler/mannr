/**
 * What `/bank/api/sync` reads and answers: the rows changed past a client's
 * cursor (see `./cursor.ts`), in the projection every member may see, and
 * the viewer's own private profile.
 *
 * The statements are plain SQL with their values inlined by `sqlInteger`:
 * they run as one D1 batch, which reads them all in one transaction, i.e.
 * one consistent snapshot, and the local dev server's `batch()` drops bound
 * parameters.
 *
 * @module
 */
import { BANK_USER_ID } from "@lib/common/displayName.ts";
import { sqlInteger } from "../d1.ts";
import { TRANSACTION_COLUMNS } from "../transaction/view.ts";
import { toUiUser, UI_USER_COLUMNS, type UiUserRow } from "../user.ts";
import {
  toUserInfo,
  toViewerSql,
  type UserInfo,
  type ViewerRow,
} from "../viewer.ts";
import { formatCursor, SYNC_VERSION_SQL, type SyncViewer } from "./cursor.ts";

/**
 * A transaction as every member may see it, its parties by id (clients name
 * them from their synced users): the {@link TRANSACTION_COLUMNS}
 */
export type SyncedTransaction = Transaction & { vouch_count: number };

/**
 * A vouch as every member may see it: who vouched for which transaction.
 * Vouches are append-only, never changed or taken back.
 */
export type SyncedVouch = { transaction_id: number; voucher_user_id: number };

/** The `transaction_vouches` columns of a {@link SyncedVouch} */
export const VOUCH_COLUMNS = "transaction_id, voucher_user_id";

/**
 * How many rows of each kind a client holds once in sync. A client whose
 * merged copy holds other counts drifted, and fetches everything anew.
 */
export type SyncCounts = {
  /** Every user but the Bank's own, which no listing shows */
  users: number;
  transactions: number;
  /** Every member's vouches */
  vouches: number;
};

/** Something that happened to the viewer while answering this very request */
export type SyncEvent = {
  /** The visit extended the viewer's login streak to a payout day */
  type: "streak_reward";
  mps: number;
};

/** The body of a `200` from `/bank/api/sync` */
export type SyncPayload = {
  /** Where the copy stands once this answer is merged: the next `since` */
  cursor: string;
  /** Whether this holds every row, so it replaces the copy, not merges in */
  full: boolean;
  viewer: UserInfo;
  /** Users changed past `since`, the Bank's own aside */
  users: UiUser[];
  /** Transactions changed past `since` */
  transactions: SyncedTransaction[];
  /** Vouches made past `since`, everyone's */
  vouches: SyncedVouch[];
  counts: SyncCounts;
  events: SyncEvent[];
};

/** Reads the users changed past global version `since`, as {@link UiUserRow}s */
export const toChangedUsersSql = (since: number): string =>
  `SELECT ${UI_USER_COLUMNS} FROM users
    WHERE id != ${sqlInteger(BANK_USER_ID)} AND version > ${sqlInteger(since)}
    ORDER BY id`;

/** Reads the transactions changed past global version `since` */
export const toChangedTransactionsSql = (since: number): string =>
  `SELECT ${TRANSACTION_COLUMNS.join(", ")} FROM transactions
    WHERE version > ${sqlInteger(since)} ORDER BY id`;

/**
 * Reads the {@link SyncedVouch}es changed past global version `since`, in
 * the order they were made. Vouches are append-only, so changed means new.
 */
export const toChangedVouchesSql = (since: number): string =>
  `SELECT ${VOUCH_COLUMNS} FROM transaction_vouches
    WHERE version > ${sqlInteger(since)}
    ORDER BY id`;

/** Reads the {@link SyncCounts} */
export const toCountsSql = (): string =>
  `SELECT
     (SELECT COUNT(*) FROM users WHERE id != ${sqlInteger(BANK_USER_ID)})
       AS users,
     (SELECT COUNT(*) FROM transactions) AS transactions,
     (SELECT COUNT(*) FROM transaction_vouches) AS vouches`;

/**
 * The rows of the statements of {@link toSnapshotSql}, in their order: the
 * global version, then what changed past `since`, the counts and the viewer
 */
export type SnapshotRows = [
  version: Array<{ version: number }>,
  users: UiUserRow[],
  transactions: SyncedTransaction[],
  vouches: SyncedVouch[],
  counts: SyncCounts[],
  viewer: ViewerRow[],
];

/**
 * Reads, run as one batch, what viewer `viewerId` needs past global version
 * `since`, all as of one moment: the {@link SnapshotRows}. Counts and rows
 * then agree, and every row an answer names, it holds.
 */
export const toSnapshotSql = (viewerId: number, since: number): string[] => [
  SYNC_VERSION_SQL,
  toChangedUsersSql(since),
  toChangedTransactionsSql(since),
  toChangedVouchesSql(since),
  toCountsSql(),
  toViewerSql(viewerId),
];

/**
 * The {@link SyncPayload} for `viewer` of the {@link SnapshotRows} read past
 * global version `since`. `streakReward` is the MPs the request's streak
 * visit paid out, 0 if none. Throws if the snapshot lacks the viewer, whom
 * the middleware just found and who can't be deleted since.
 */
export const toSyncPayload = (
  {
    viewer,
    since,
    rows: [[{ version }], users, transactions, vouches, [counts], [profile]],
    streakReward,
  }: {
    viewer: SyncViewer;
    since: number;
    rows: SnapshotRows;
    streakReward: number;
  },
): SyncPayload => {
  if (!profile) throw new Error(`Viewer ${viewer.userId} vanished`);
  return {
    cursor: formatCursor(viewer, version),
    full: since === 0,
    viewer: toUserInfo(profile),
    users: users.map(toUiUser),
    transactions,
    vouches,
    counts,
    events: streakReward > 0
      ? [{ type: "streak_reward", mps: streakReward }]
      : [],
  };
};

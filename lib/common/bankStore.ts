/**
 * The viewer's local copy of the bank, kept in sync through
 * `/bank/api/sync` (see `lib/server/sync`), and what pages read from it.
 * Pure: storing it and fetching syncs is `lib/client/bankStore.ts`'s job.
 *
 * @module
 */
import type {
  SyncCounts,
  SyncedTransaction,
  SyncedVouch,
  SyncPayload,
} from "@lib/server/sync/payload.ts";
import type {
  Balance,
  TransactionChange,
  TransactionView,
} from "@lib/server/transaction/view.ts";
import type { UserInfo } from "@lib/server/viewer.ts";
import { displayName } from "./displayName.ts";
import { hasRole } from "./roles.ts";
import {
  getTransactionDirection,
  type TransactionDirection,
} from "./transactionDirection.ts";
import { mayVouchFor } from "./vouch.ts";

/** `localStorage` key of the {@link BankStore} */
export const BANK_STORE_KEY = "MANNR:bank:v1";

/**
 * `localStorage` keys of the profile caches the store replaced; the oldest
 * may hold someone else's profile, so they are only ever deleted
 */
export const RETIRED_STORE_KEYS = ["MANNR:user-info:v2", "MANNR:user-info"];

/** How long after a sync a page coming back into view skips syncing, in ms */
export const RESYNC_AFTER_MS = 30_000;

/**
 * How long a sync's request may go unanswered before it counts as the
 * server being out of reach, in ms: a connection that never answers (a
 * captive portal, a dead hotspot) would otherwise never show as offline
 */
export const SYNC_TIMEOUT_MS = 10_000;

/** Waits between retries of a sync that couldn't reach the server, in ms */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

/**
 * How long to wait before retrying a sync after `failures` syncs in a row
 * couldn't reach the server (1 or more): soon after a blip, then backing
 * off to every 30 s
 */
export const retryDelay = (failures: number): number =>
  RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length) - 1];

/**
 * The viewer's copy of the bank, as of `cursor`, and the viewer hint
 * (`<userId>.<sessionVersion>`, see `VIEWER_COOKIE`) it was synced under.
 * Rows are keyed by id; `syncedAt` is epoch ms of the last answered sync.
 */
export type BankStore = {
  viewerKey: string;
  cursor: string;
  syncedAt: number;
  viewer: UserInfo;
  users: Record<string, UiUser>;
  transactions: Record<string, SyncedTransaction>;
  /** Who vouched for each transaction: voucher ids by transaction id */
  vouches: Record<string, number[]>;
};

/**
 * What to do with a stored copy: use it (`null` when there is none of the
 * viewer's, so the caller drops whatever is stored and syncs everything),
 * or show nothing until a probe tells who the viewer is (see
 * {@link decideProbe}).
 */
export type StoreDecision =
  | { action: "use"; store: BankStore | null }
  | { action: "probe" };

/**
 * Whether to show `stored` to the viewer named by `viewerKey` (the viewer
 * hint, `null` if missing): only ever their own copy. Without a hint the
 * session may still be live (sessions from before the hint existed lack
 * it, and static pages can't set it), so nobody's copy is shown until a
 * probe tells.
 */
export const decideStore = (
  viewerKey: string | null,
  stored: BankStore | null,
): StoreDecision => {
  if (viewerKey === null) return { action: "probe" };
  return {
    action: "use",
    store: stored?.viewerKey === viewerKey ? stored : null,
  };
};

/**
 * What a page loaded without the viewer hint does after probing: asking
 * for a full sync without it. A live session's answer sets the hint, which
 * the page adopts as its viewer, keeping the answer. Without a live
 * session, or if even a successful answer set no hint (reloading would
 * only probe again, forever), it leaves for the login page; a banned
 * viewer for the banned page. No answer (`null`, e.g. offline) or a failed
 * one tells nothing: the page shows nothing and probes again on its next
 * occasion, rather than sending someone logged in to log in again.
 */
export type ProbeDecision =
  | { action: "adopt"; viewerKey: string }
  | { action: "logged-out" }
  | { action: "banned" }
  | { action: "retry" };

/**
 * See {@link ProbeDecision}: `status` is the probe's answer's, `null` if
 * none arrived, and `cookieViewerKey` the viewer hint after it, `null` if
 * still missing
 */
export const decideProbe = (
  status: number | null,
  cookieViewerKey: string | null,
): ProbeDecision => {
  if (status === 401) return { action: "logged-out" };
  if (status === 403) return { action: "banned" };
  if (status === null || status < 200 || status >= 300) {
    return { action: "retry" };
  }
  return cookieViewerKey === null
    ? { action: "logged-out" }
    : { action: "adopt", viewerKey: cookieViewerKey };
};

/**
 * What a page belonging to viewer `pageViewerKey` does when the viewer hint
 * now reads `cookieViewerKey` (`null` if missing), e.g. after another tab
 * logged out or in: carry on, leave for the login page, or reload as
 * whoever is logged in now. Its copy and what it shows are the old
 * viewer's either way.
 */
export type ViewerCheck = { action: "keep" | "logged-out" | "reload" };

/** See {@link ViewerCheck} */
export const checkViewer = (
  pageViewerKey: string,
  cookieViewerKey: string | null,
): ViewerCheck => ({
  action: cookieViewerKey === null
    ? "logged-out"
    : cookieViewerKey === pageViewerKey
    ? "keep"
    : "reload",
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The copy stored under {@link BANK_STORE_KEY}, or `null` if `raw` is
 * missing or isn't one. Rows are taken as stored: only `mergeSync`'s
 * results are written there.
 */
export const parseStore = (raw: string | null): BankStore | null => {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed) &&
      typeof parsed.viewerKey === "string" &&
      typeof parsed.cursor === "string" &&
      typeof parsed.syncedAt === "number" &&
      isRecord(parsed.viewer) &&
      isRecord(parsed.users) &&
      isRecord(parsed.transactions) &&
      isRecord(parsed.vouches)
    ) {
      return {
        viewerKey: parsed.viewerKey,
        cursor: parsed.cursor,
        syncedAt: parsed.syncedAt,
        viewer: parsed.viewer as UserInfo,
        users: parsed.users as BankStore["users"],
        transactions: parsed.transactions as BankStore["transactions"],
        vouches: parsed.vouches as BankStore["vouches"],
      };
    }
  } catch {
    // Unparsable, e.g. written by hand: treated like nothing stored
  }
  return null;
};

const byId = <T extends { id: number }>(rows: T[]): Record<string, T> =>
  Object.fromEntries(rows.map((row) => [row.id, row]));

/**
 * `vouches` with `vouch` added, unless held already: a row changed after
 * the server read its version comes twice
 */
const addVouch = (
  vouches: BankStore["vouches"],
  { transaction_id, voucher_user_id }: SyncedVouch,
): BankStore["vouches"] => {
  const vouchers = vouches[transaction_id] ?? [];
  return vouchers.includes(voucher_user_id) ? vouches : {
    ...vouches,
    [transaction_id]: [...vouchers, voucher_user_id],
  };
};

/** Whether user `userId` vouched for transaction `transactionId` */
export const hasVouched = (
  store: BankStore,
  transactionId: number,
  userId: number,
): boolean => store.vouches[transactionId]?.includes(userId) ?? false;

/**
 * `store` with the sync answer `payload` applied at `now` (epoch ms): a
 * full answer replaces the copy, a partial one merges in by id. Rows are
 * never deleted on the server, so merging never needs to drop one.
 */
export const mergeSync = (
  store: BankStore | null,
  payload: SyncPayload,
  viewerKey: string,
  now: number,
): BankStore => {
  const base = payload.full || !store ? null : store;
  return {
    viewerKey,
    cursor: payload.cursor,
    syncedAt: now,
    viewer: payload.viewer,
    users: { ...base?.users, ...byId(payload.users) },
    transactions: { ...base?.transactions, ...byId(payload.transactions) },
    vouches: payload.vouches.reduce(addVouch, base?.vouches ?? {}),
  };
};

/**
 * `store` with the fresh `balances` a write answered: those of the users it
 * holds, the viewer's own included
 */
const applyBalances = (store: BankStore, balances: Balance[]): BankStore => {
  const own = balances.find(({ userId }) => userId === store.viewer.userId);
  return {
    ...store,
    users: {
      ...store.users,
      ...Object.fromEntries(
        balances.filter(({ userId }) => userId in store.users)
          .map(({ userId, mps }) => [userId, { ...store.users[userId], mps }]),
      ),
    },
    viewer: own
      ? { ...store.viewer, mps: own.mps, reserved_mps: own.reserved_mps }
      : store.viewer,
  };
};

/**
 * `store` with what creating a transaction answered: the transaction (as
 * members see it, without the names and side the page listed it with) and
 * the balances it moved. The cursor stays: the next sync brings both again.
 */
export const applyCreated = (
  store: BankStore,
  created: { transaction: TransactionView; balances: Balance[] },
): BankStore => {
  const {
    creator_name: _creator,
    sender_name: _sender,
    recipient_name: _recipient,
    direction: _direction,
    ...transaction
  } = created.transaction;
  return applyBalances(
    {
      ...store,
      transactions: { ...store.transactions, [transaction.id]: transaction },
    },
    created.balances,
  );
};

/**
 * `store` with what a vouch (`vouched`, so it becomes the viewer's) or a
 * revocation answered: the transaction's fresh state, if held, and the
 * balances it moved. The cursor stays: the next sync brings both again.
 */
export const applyTransactionChange = (
  store: BankStore,
  { transaction: state, balances }: TransactionChange,
  { vouched }: { vouched: boolean },
): BankStore => {
  const held = store.transactions[state.id];
  return applyBalances(
    {
      ...store,
      transactions: held
        ? { ...store.transactions, [state.id]: { ...held, ...state } }
        : store.transactions,
      vouches: vouched
        ? addVouch(store.vouches, {
          transaction_id: state.id,
          voucher_user_id: store.viewer.userId,
        })
        : store.vouches,
    },
    balances,
  );
};

/**
 * Whether `store` holds other row counts than the server's `counts`, so
 * merging went wrong somewhere and the copy must be fetched whole anew
 */
export const isDrifted = (store: BankStore, counts: SyncCounts): boolean =>
  Object.keys(store.users).length !== counts.users ||
  Object.keys(store.transactions).length !== counts.transactions ||
  Object.values(store.vouches).flat().length !== counts.vouches;

/** Every user, richest first, ties in order of joining (by id) */
export const leaderboard = (store: BankStore): UiUser[] =>
  Object.values(store.users).sort((a, b) => b.mps - a.mps || a.id - b.id);

/**
 * The `users` whose first or last name holds `query`, ignoring case and
 * surrounding space, in their order; all of them for an empty query
 */
export const searchUsers = (users: UiUser[], query: string): UiUser[] => {
  const needle = query.trim().toLowerCase();
  return users.filter(({ first_name, last_name }) =>
    first_name.toLowerCase().includes(needle) ||
    last_name.toLowerCase().includes(needle)
  );
};

/**
 * The transactions on user `userId`'s side `direction`, newest first:
 * received are those to them, sent are transfers from them. Must agree with
 * {@link getTransactionDirection}; a mint naming them as sender (seeded
 * Bank mints do) is still only its recipient's.
 */
export const userHistory = (
  store: BankStore,
  userId: number,
  direction: TransactionDirection,
): SyncedTransaction[] =>
  Object.values(store.transactions)
    .filter((transaction) =>
      direction === "incoming"
        ? transaction.recipient_user_id === userId
        : transaction.transaction_type === "transfer" &&
          transaction.sender_user_id === userId
    )
    .sort((a, b) => b.created_at - a.created_at || b.id - a.id);

/**
 * What a history card says of its transaction's state, from the viewer's
 * side. An active one, the normal case, says nothing. A pending one says
 * whether the viewer may vouch for it now (`vouchable`), already has
 * (`vouched`), or neither (`pending`), with its vouches so far of the
 * `required` ones.
 */
export type CardStatus =
  | { kind: "active" }
  | { kind: "revoked" }
  | {
    kind: "pending" | "vouchable" | "vouched";
    vouches: number;
    required: number;
  };

/** A transaction as a card in a user's history shows it */
export type HistoryCard = {
  transaction: SyncedTransaction;
  direction: TransactionDirection;
  /** Who the card names: the creator of received, the recipient of sent */
  counterparty: string;
  status: CardStatus;
  /** Whether the viewer may revoke it */
  canRevoke: boolean;
  /**
   * Whether the viewer may ask people to vouch for it: pending, and theirs,
   * as its creator or recipient (see {@link askCandidates})
   */
  canAsk: boolean;
};

/** The {@link CardStatus} of `transaction` for a viewer who `mayVouch` */
const toCardStatus = (
  transaction: SyncedTransaction,
  { mayVouch, vouched }: { mayVouch: boolean; vouched: boolean },
): CardStatus => {
  if (transaction.status !== "pending") return { kind: transaction.status };
  const progress = {
    vouches: transaction.vouch_count,
    required: transaction.required_vouches,
  };
  if (vouched) return { kind: "vouched", ...progress };
  return { kind: mayVouch ? "vouchable" : "pending", ...progress };
};

/**
 * How user `userId`, as `store` holds them, is named in lists: see
 * {@link displayName}. "Unknown" if the copy lacks them.
 */
const nameOf = (store: BankStore, userId: number): string => {
  const user = userId in store.users
    ? store.users[userId]
    : { id: userId, first_name: "" };
  return displayName(user) || "Unknown";
};

/**
 * The {@link HistoryCard} of `transaction` in the history of
 * `profileUserId`, for the viewer of `store`
 */
export const toHistoryCard = (
  store: BankStore,
  transaction: SyncedTransaction,
  profileUserId: number,
): HistoryCard => {
  const { userId, roles } = store.viewer;
  const direction = getTransactionDirection(transaction, profileUserId);
  const mayVouch = mayVouchFor(transaction, {
    userId,
    hasVouchRole: hasRole(roles, "vouch_mt"),
  });
  return {
    transaction,
    direction,
    counterparty: nameOf(
      store,
      direction === "incoming"
        ? transaction.created_by_user_id
        : transaction.recipient_user_id,
    ),
    status: toCardStatus(transaction, {
      mayVouch,
      vouched: hasVouched(store, transaction.id, userId),
    }),
    canRevoke: hasRole(roles, "revoke_transaction") &&
      transaction.status !== "revoked",
    canAsk: transaction.status === "pending" &&
      (transaction.created_by_user_id === userId ||
        transaction.recipient_user_id === userId),
  };
};

/** Someone the asker may ask to vouch, and whether they already did */
export type AskCandidate = { user: UiUser; vouched: boolean };

/**
 * Whom user `askerId` may ask to vouch for `transaction`: everyone in
 * `store` who may vouch for it (see {@link mayVouchFor}), neither banned
 * nor the asker, by first name. Those who already vouched come last, to be
 * shown but not asked again.
 */
export const askCandidates = (
  store: BankStore,
  transaction: SyncedTransaction,
  askerId: number,
): AskCandidate[] =>
  Object.values(store.users)
    .filter((user) =>
      user.id !== askerId && !user.banned &&
      mayVouchFor(transaction, {
        userId: user.id,
        hasVouchRole: user.mayVouch,
      })
    )
    .map((user) => ({
      user,
      vouched: hasVouched(store, transaction.id, user.id),
    }))
    .sort((a, b) =>
      Number(a.vouched) - Number(b.vouched) ||
      a.user.first_name.localeCompare(b.user.first_name)
    );

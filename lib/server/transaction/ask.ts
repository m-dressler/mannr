/**
 * Asking for vouches: a party to a pending transaction pushes a request to
 * people they pick, those who were there. Nothing about it is stored: each
 * request is tagged by transaction, so a newer one replaces the last on a
 * device rather than piling up, and one asked again within
 * {@link ASK_QUIET_SECONDS} shows there silently.
 *
 * @module
 */
import { formatMpText } from "@lib/common/mps.ts";
import type { PushNotification } from "@lib/common/push.ts";
import { reasonText } from "@lib/common/reason.ts";
import { hasRole } from "@lib/common/roles.ts";
import { mayVouchFor, type VouchedTransaction } from "@lib/common/vouch.ts";

/**
 * How long after an ask alerted a device, another about the same
 * transaction stays silent there: the only limit on asking, kept by the
 * receiving device (see `quietWithin` in `PushNotification`)
 */
export const ASK_QUIET_SECONDS = 3600;

/**
 * The most people one request may ask. It bounds the endpoint's query
 * parameters, which D1 caps at 100, so the sheet lets no more be picked.
 */
export const MAX_ASKED = 50;

/** What of a pending transaction asking for vouches reads */
export type AskedTransaction = VouchedTransaction & {
  id: number;
  reason: string;
  vouch_count: number;
  required_vouches: number;
};

/**
 * Whom a request for vouches reaches: `asked` get it pushed;
 * `withoutNotifications` may vouch but get no pushes, so the asker should
 * tell them in person; `skipped` may not vouch now (they vouched meanwhile,
 * are a party, banned, lack the role, or don't exist), and hear nothing.
 * Ids in the order requested.
 */
export type AskPlan = {
  asked: number[];
  withoutNotifications: number[];
  skipped: number[];
};

/**
 * The {@link AskPlan} of `askerId` asking `requested` (ids as posted) to
 * vouch for `transaction`, given the `users` rows of those requested, who
 * already vouched (`vouchers`) and who of them has notifications on
 * (`reachable`)
 */
export const planAsk = (
  { transaction, askerId, requested, users, vouchers, reachable }: {
    transaction: VouchedTransaction;
    askerId: number;
    requested: number[];
    users: Array<{ id: number; roles: number; banned_at: number | null }>;
    vouchers: number[];
    reachable: number[];
  },
): AskPlan => {
  const byId = new Map(users.map((row) => [row.id, row]));
  /** Whether user `id` may vouch now, and isn't the one asking */
  const mayBeAsked = (id: number): boolean => {
    const row = byId.get(id);
    return row !== undefined && id !== askerId && row.banned_at === null &&
      !vouchers.includes(id) &&
      mayVouchFor(transaction, {
        userId: id,
        hasVouchRole: hasRole(row.roles, "vouch_mt"),
      });
  };
  const unique = [...new Set(requested)];
  const eligible = unique.filter(mayBeAsked);
  return {
    asked: eligible.filter((id) => reachable.includes(id)),
    withoutNotifications: eligible.filter((id) => !reachable.includes(id)),
    skipped: unique.filter((id) => !mayBeAsked(id)),
  };
};

/**
 * The request for vouches on `transaction` from `askerName`, about the
 * subject (its recipient) `subjectName`. It opens the subject's page under
 * `origin`, where the transaction's Vouch button waits.
 */
export const toAskNotification = (
  { transaction, askerName, subjectName, origin }: {
    transaction: AskedTransaction;
    askerName: string;
    subjectName: string;
    origin: string;
  },
): PushNotification => ({
  title: `${askerName} asks for your vouch`,
  body: `${subjectName}: ${
    formatMpText(transaction.delta, { signed: true, locale: "en-US" })
  } for ${
    reasonText(transaction.reason)
  } (${transaction.vouch_count}/${transaction.required_vouches} vouches)`,
  navigate:
    new URL(`/bank/users/${transaction.recipient_user_id}`, origin).href,
  tag: `ask-${transaction.id}`,
  quietWithin: ASK_QUIET_SECONDS,
});

import { ApiError, createErrorResponse } from "@lib/server/error.ts";
import { notifyUsers } from "@lib/server/push/notify.ts";
import {
  type AskPlan,
  MAX_ASKED,
  planAsk,
  toAskNotification,
} from "@lib/server/transaction/ask.ts";
import { BankData } from "../../../../+types.ts";

/** The answer to asking for vouches: whom it reached, see {@link AskPlan} */
export type AskAnswer = AskPlan;

const isValidTransactionId = (id: string | string[]): id is string =>
  typeof id === "string" && /^[0-9]+$/.test(id);

/** The posted `user` fields as ids, or `null` if any isn't one */
const parseUserIds = (values: FormDataEntryValue[]): number[] | null => {
  const ids = values.map((value) =>
    typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : NaN
  );
  return ids.every(Number.isSafeInteger) ? ids : null;
};

/**
 * A refusal: `message` for whoever reads the answer, `toastKey` for the
 * page to say why (see the user page's `toast.errors`)
 */
const refuse = (message: string, status: number, toastKey: string) =>
  createErrorResponse(new ApiError(message, status, toastKey));

/** `?, ?, …` for `count` parameters */
const placeholders = (count: number) =>
  Array.from({ length: count }, () => "?").join(", ");

/**
 * Asks the users posted as `user` fields to vouch for a pending
 * transaction, by push. Only its parties, the creator and the recipient,
 * may ask; whom may be asked is planned by {@link planAsk}. Nothing is
 * stored: the push is tagged by transaction (see `toAskNotification`).
 */
export const onRequestPost: PagesFunction<Env, "transactionId", BankData> =
  async (ctx) => {
    if (!isValidTransactionId(ctx.params.transactionId)) return ctx.next();
    const transactionId = Number(ctx.params.transactionId);
    const askerId = ctx.data.token.userId;

    const requested = parseUserIds(
      (await ctx.request.formData()).getAll("user"),
    );
    if (!requested || requested.length === 0 || requested.length > MAX_ASKED) {
      return refuse(
        `Pick 1 to ${MAX_ASKED} people to ask, by id`,
        400,
        "ask_invalid",
      );
    }

    const transaction = await ctx.env.DB.prepare(
      "SELECT * FROM transactions WHERE id = ?",
    ).bind(transactionId).first<Transaction & { vouch_count: number }>();
    if (!transaction) {
      return refuse(
        `Transaction with ID ${transactionId} not found`,
        404,
        "ask_failed",
      );
    }
    if (
      transaction.created_by_user_id !== askerId &&
      transaction.recipient_user_id !== askerId
    ) {
      return refuse(
        "Only the transaction's creator and recipient may ask",
        403,
        "ask_not_party",
      );
    }
    if (transaction.status !== "pending") {
      return refuse(
        `Transaction is ${transaction.status}: it needs no vouches`,
        409,
        "ask_not_pending",
      );
    }

    // The asker and the subject are read along for their names
    const read = [
      ...new Set([...requested, askerId, transaction.recipient_user_id]),
    ];
    const { results: users } = await ctx.env.DB.prepare(
      `SELECT id, first_name, roles, banned_at FROM users
        WHERE id IN (${placeholders(read.length)})`,
    ).bind(...read).all<
      {
        id: number;
        first_name: string;
        roles: number;
        banned_at: number | null;
      }
    >();
    const { results: vouches } = await ctx.env.DB.prepare(
      "SELECT voucher_user_id FROM transaction_vouches WHERE transaction_id = ?",
    ).bind(transactionId).all<{ voucher_user_id: number }>();
    const { results: subscribed } = await ctx.env.DB.prepare(
      `SELECT DISTINCT user_id FROM push_subscriptions
        WHERE user_id IN (${placeholders(requested.length)})`,
    ).bind(...requested).all<{ user_id: number }>();

    const plan = planAsk({
      transaction,
      askerId,
      requested,
      users,
      vouchers: vouches.map(({ voucher_user_id }) => voucher_user_id),
      reachable: subscribed.map(({ user_id }) => user_id),
    });

    if (plan.asked.length > 0) {
      const nameOf = (id: number) =>
        users.find((user) => user.id === id)?.first_name ?? "Someone";
      const notification = toAskNotification({
        transaction,
        askerName: nameOf(askerId),
        subjectName: nameOf(transaction.recipient_user_id),
        origin: new URL(ctx.request.url).origin,
      });
      ctx.waitUntil(notifyUsers(ctx.env, plan.asked, notification, {
        ttlSeconds: 24 * 3600,
        urgency: "normal",
        topic: notification.tag,
      }, Date.now()));
    }

    return Response.json(plan satisfies AskAnswer);
  };

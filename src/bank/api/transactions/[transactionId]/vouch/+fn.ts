import { hasRole } from "@lib/common/roles.ts";
import { isSelfPenalty } from "@lib/common/selfPenalty.ts";
import { wroteOneRow } from "@lib/server/d1.ts";
import { toActivationStatements } from "@lib/server/transaction/activate.ts";
import { notifyTransactionEvent } from "@lib/server/transaction/notifications.ts";
import {
  affectedUserIds,
  type Balance,
  toBalancesStatement,
  toTransactionStateStatement,
  type TransactionChange,
  type TransactionState,
} from "@lib/server/transaction/view.ts";
import { vouchTransaction } from "@lib/server/transaction/vouch.ts";
import { BankData } from "../../../../+types.ts";

const isValidTransactionId = (id: string | string[]): id is string =>
  typeof id === "string" && /^[0-9]+$/.test(id);

export const onRequestPost: PagesFunction<Env, "transactionId", BankData> =
  async (ctx) => {
    if (!isValidTransactionId(ctx.params.transactionId)) return ctx.next();

    const transactionId = Number(ctx.params.transactionId);
    const voucherUserId = ctx.data.token.userId;

    // Get the transaction
    const transaction = await ctx.env.DB.prepare(
      "SELECT * FROM transactions WHERE id = ?",
    ).bind(transactionId).first<Transaction>();

    if (!transaction) {
      return Response.json({
        message: `Transaction with ID ${transactionId} not found`,
      }, { status: 404 });
    }

    // Check transaction is pending
    if (transaction.status !== "pending") {
      return Response.json({
        message: `Transaction is ${transaction.status}, cannot vouch`,
      }, { status: 400 });
    }

    // The loser of a negative mint may always accept it, and that alone approves it
    const selfPenalty = isSelfPenalty(transaction, voucherUserId);

    if (!selfPenalty) {
      // Check if user has vouch_mt role (role 2)
      if (!hasRole(ctx.data.token.roles, "vouch_mt")) {
        return Response.json({
          message: "Insufficient permissions to vouch for transactions",
        }, { status: 403 });
      }

      // Cannot vouch for own transactions
      if (transaction.created_by_user_id === voucherUserId) {
        return Response.json({
          message: "Cannot vouch for your own transactions",
        }, { status: 400 });
      }

      // Cannot vouch if you're the recipient
      if (transaction.recipient_user_id === voucherUserId) {
        return Response.json({
          message: "Cannot vouch for transactions you are receiving",
        }, { status: 400 });
      }
    }

    // Insert vouch (will fail with UNIQUE constraint if already vouched)
    const vouchResult = await vouchTransaction(
      ctx.env.DB,
      transaction.id,
      voucherUserId,
    );

    if (vouchResult.error) {
      // Check if it's a duplicate vouch
      if (vouchResult.error.includes("UNIQUE")) {
        return Response.json({
          message: "You have already vouched for this transaction",
        }, { status: 400 });
      }
      return Response.json({ message: vouchResult.error }, { status: 500 });
    }

    // Count total vouches
    const vouchCountResult = await ctx.env.DB.prepare(
      "SELECT COUNT(*) as count FROM transaction_vouches WHERE transaction_id = ?",
    ).bind(transactionId).first<{ count: number }>();

    const vouchCount = vouchCountResult?.count ?? 0;
    const approved = selfPenalty || vouchCount >= transaction.required_vouches;

    // If approved, activate transaction and apply MPs in one transaction,
    // then read back what the page shows of it
    const writes = approved ? toActivationStatements(transaction) : [];
    const results = await ctx.env.DB.batch(
      [
        ...writes,
        toTransactionStateStatement(transaction.id),
        toBalancesStatement(affectedUserIds(transaction)),
      ].map(({ sql, params }) => ctx.env.DB.prepare(sql).bind(...params)),
    );

    // Check for errors in batch
    const errors = results.filter((r) => r.error);
    if (errors.length > 0) {
      return Response.json({ message: errors[0].error }, { status: 500 });
    }

    /** Only the request that won the pending → active swap applied the MPs */
    const activated = approved && wroteOneRow(results[0]);
    // Each read's rows are of the shape its statement selects
    const [state] = results[writes.length].results as TransactionState[];
    const balances = results[writes.length + 1].results as Balance[];

    ctx.waitUntil(notifyTransactionEvent(
      ctx.env,
      { type: "vouched", transaction, vouchCount, approved, activated },
      voucherUserId,
      new URL(ctx.request.url).origin,
      Date.now(),
    ));

    return Response.json({
      success: true,
      activated,
      ...{ transaction: state, balances } satisfies TransactionChange,
    });
  };

import { toGravatarUrl } from "@lib/common/gravatar.ts";
import { hasRole } from "@lib/common/roles.ts";
import { isSelfPenalty } from "@lib/common/selfPenalty.ts";
import {
  ApiError,
  createSuccessResponse,
  forwardErrors,
} from "@lib/server/error.ts";
import { wroteOneRow } from "@lib/server/d1.ts";
import { getLocale } from "@lib/server/locale.ts";
import type { Statement } from "@lib/server/streak.ts";
import { template } from "@lib/server/template.ts";
import {
  type NewTransaction,
  toCreatedTransactionStatement,
  toCreateStatements,
  type TransactionParties,
} from "@lib/server/transaction/create.ts";
import { isValidDelta } from "@lib/server/transaction/delta.ts";
import { notifyTransactionEvent } from "@lib/server/transaction/notifications.ts";
import { calculateRequiredVouches } from "@lib/server/transaction/requiredVouches.ts";
import {
  affectedUserIds,
  type Balance,
  toBalancesStatement,
  toTransactionView,
  type TransactionView,
  type TransactionViewRow,
} from "@lib/server/transaction/view.ts";
import { toUiUser, UI_USER_COLUMNS, type UiUserRow } from "@lib/server/user.ts";
import { BankData } from "../../+types.ts";
import BANK_METADATA_RAW from "../../meta.json" with { type: "json" };

const BANK_METADATA = BANK_METADATA_RAW as unknown as BankMetadata;

const isValidUserId = (userId: string | string[]): userId is string =>
  typeof userId === "string" && /^[0-9]+$/.test(userId);

/**
 * What a create answers, retried or not: the transaction as the history
 * lists it on the page it was created on, and the fresh balances of the
 * users it moved MPs of (or will, once vouched through)
 */
export type CreatedTransaction = {
  transaction: TransactionView;
  balances: Balance[];
};

/** The longest `client_key` accepted; the page sends 36-character UUIDs */
const MAX_CLIENT_KEY_LENGTH = 128;

const getUser = async (
  db: D1Database,
  userId: string,
): Promise<UiUserRow | Error> => {
  const userRaw = await db.prepare(
    `SELECT ${UI_USER_COLUMNS} FROM users WHERE id == ?`,
  )
    .bind(Number(userId))
    .first<UiUserRow>();

  if (userRaw) return userRaw;
  else return new Error(`User with ID ${userId} not found`);
};

export const onRequestGet: PagesFunction<Env, "userId", BankData> = async ({
  env,
  params,
  request,
  next,
}) => {
  if (!isValidUserId(params.userId)) return next();

  const userRaw = await getUser(env.DB, params.userId);
  if (userRaw instanceof Error) {
    return Response.json({ message: userRaw.message }, { status: 404 });
  }

  const user = toUiUser(userRaw);

  const htmlResponse = await env.ASSETS.fetch(
    new URL("/bank/users/[userId]/", request.url),
  );
  const html = template(await htmlResponse.text(), {
    NAME: user.first_name,
    TOKENS: new Intl.NumberFormat(getLocale(request)).format(
      user.mps,
    ),
    // Unformatted, so the client can update the balance without parsing it
    BALANCE: user.mps,
    AVATAR_SRC: toGravatarUrl(user.gravatarId),
    AVATAR_ALT: user.first_name + ` profile picture`,
    GRAVATAR_ID: user.gravatarId,
    USER_ID: user.id,
    BANNED: user.banned ? "true" : "false",
  });

  return new Response(html, htmlResponse);
};

export const onRequestPost = forwardErrors<Env, "userId", BankData>(async (
  ctx,
) => {
  if (!isValidUserId(ctx.params.userId)) return ctx.next();

  const recipientUser = await getUser(ctx.env.DB, ctx.params.userId);
  if (recipientUser instanceof Error) {
    throw new ApiError(recipientUser.message, 404, "user_not_found");
  }

  const body = await ctx.request.formData();
  const reason = body.get("reason");
  if (!reason || typeof reason !== "string") {
    throw new ApiError(
      "Invalid request body: Property `reason` is missing or invalid.",
      400,
      "invalid_reason",
    );
  }

  // Check for transfer vs mint mode
  const mode = body.get("mode");

  // Determine delta and reason
  let delta: number;
  let finalReason: string;

  if (reason.startsWith("id:")) {
    // Standard transaction (from meta.json)
    const reasonId = reason.substring(3);
    const { standardTransactions } = BANK_METADATA;
    const transaction = standardTransactions[reasonId];
    if (!transaction) {
      throw new ApiError(
        `Invalid request body: Property "reason" references unknown standard transaction id: ${reasonId}`,
        400,
        "invalid_reason",
      );
    }
    delta = transaction[1];
    finalReason = reason;
  } else {
    // Custom delta from form
    const deltaStr = body.get("delta");
    if (!deltaStr || typeof deltaStr !== "string") {
      throw new ApiError(
        "Custom transactions require a delta value",
        400,
        "invalid_delta",
      );
    }

    delta = parseInt(deltaStr, 10);
    if (body.has("negative")) delta = -delta;
    if (!isValidDelta(delta)) {
      throw new ApiError(
        "Delta must be a non-zero whole number",
        400,
        "invalid_delta",
      );
    }

    finalReason = reason;
  }

  // A form posted without a key (e.g. without scripts) can't be retried
  // anyway, so any fresh key will do
  const clientKeyRaw = body.get("client_key");
  const clientKey = typeof clientKeyRaw === "string" && clientKeyRaw !== ""
    ? clientKeyRaw
    : crypto.randomUUID();
  if (clientKey.length > MAX_CLIENT_KEY_LENGTH) {
    throw new ApiError(
      "Invalid request body: `client_key` too long",
      400,
      "generic",
    );
  }

  const createdByUserId = ctx.data.token.userId;
  const isTransfer = mode === "transfer";

  if (isTransfer) {
    // Transfer mode - requires transfer_mt role
    if (!hasRole(ctx.data.token.roles, "transfer_mt")) {
      throw new ApiError(
        "Insufficient permissions to transfer tokens",
        403,
        "insufficient_permissions",
      );
    }

    // Prevent self-transfers
    if (recipientUser.id === createdByUserId) {
      throw new ApiError(
        "Cannot transfer Masculinity Points to yourself",
        400,
        "self_transfer",
      );
    }
  } else if (!hasRole(ctx.data.token.roles, "create_mt")) {
    // Mint mode - creates new MPs, requires create_mt role
    throw new ApiError(
      "Insufficient permissions to create tokens",
      403,
      "insufficient_permissions",
    );
  }

  /**
   * The parties and amount: a negative transfer has the profile owner send
   * to the creator instead, so `delta` is always what the recipient gains.
   */
  const parties: TransactionParties = !isTransfer
    ? {
      transaction_type: "mint",
      sender_user_id: null,
      recipient_user_id: recipientUser.id,
      delta,
    }
    : delta < 0
    ? {
      transaction_type: "transfer",
      sender_user_id: recipientUser.id,
      recipient_user_id: createdByUserId,
      delta: -delta,
    }
    : {
      transaction_type: "transfer",
      sender_user_id: createdByUserId,
      recipient_user_id: recipientUser.id,
      delta,
    };

  // Only mints require vouches, transfers are instant
  const requiredVouches = parties.transaction_type === "mint"
    ? calculateRequiredVouches(parties.delta)
    : 0;

  /**
   * Creator's auto-vouch counts only if they are an outside party — i.e.
   * neither the sender nor the recipient of the transaction. Without this
   * a self-mint would silently grant the creator a free vouch on themselves.
   */
  const isThirdParty = createdByUserId !== parties.sender_user_id &&
    createdByUserId !== parties.recipient_user_id;
  const existingVouches = isThirdParty ? 1 : 0;
  /** Approved outright when the loser of a negative mint created it themselves */
  const isActive = existingVouches >= requiredVouches ||
    isSelfPenalty(parties, createdByUserId);

  const newTransaction: NewTransaction = {
    ...parties,
    reason: finalReason,
    created_by_user_id: createdByUserId,
    status: isActive ? "active" : "pending",
    required_vouches: requiredVouches,
    client_key: clientKey,
  };

  const { DB } = ctx.env;
  const prepare = ({ sql, params }: Statement) =>
    DB.prepare(sql).bind(...params);
  const readCreated = toCreatedTransactionStatement(clientKey, createdByUserId);
  /**
   * Answers with `row` as the page lists it, and `balances`, toasting its
   * status. A retry may find it revoked since, which is no success.
   */
  const respond = (row: TransactionViewRow, balances: Balance[]) => {
    if (row.status === "revoked") {
      throw new ApiError(
        "This transaction was revoked",
        409,
        "transaction_revoked",
      );
    }
    return createSuccessResponse(
      ctx.request,
      {
        transaction: toTransactionView(row, recipientUser.id),
        balances,
      } satisfies CreatedTransaction,
      row.status === "active" ? "transaction_success" : "transaction_created",
    );
  };

  // A retried submit: answer with what the first one created
  const existing = await prepare(readCreated).first<TransactionViewRow>();
  if (existing) {
    const { results: balances } = await prepare(
      toBalancesStatement(affectedUserIds(existing)),
    ).all<Balance>();
    return respond(existing, balances);
  }

  // The money moves and the outcome is read back in one transaction
  const { writes, insertIndex } = toCreateStatements(newTransaction, {
    autoVouch: isThirdParty,
  });
  const results = await DB.batch([
    ...writes.map(prepare),
    prepare(readCreated),
    prepare(toBalancesStatement(affectedUserIds(newTransaction))),
  ]);
  // Each read's rows are of the shape its statement selects
  const [row] = results[writes.length].results as TransactionViewRow[];
  const balances = results[writes.length + 1].results as Balance[];

  if (!row) {
    if (newTransaction.transaction_type === "mint") {
      // Unexpected: a mint is only skipped for a key the creator already
      // used, and then the read-back finds that transaction
      throw new ApiError(
        "Failed to create transaction",
        409,
        "transaction_failed",
      );
    }
    const sender = balances.find(({ userId }) =>
      userId === newTransaction.sender_user_id
    );
    const available = sender ? sender.mps - sender.reserved_mps : 0;
    throw new ApiError(
      `Insufficient balance. Available: MP ${available}, Required: MP ${newTransaction.delta}`,
      400,
      "insufficient_balance",
    );
  }

  // A concurrent retry may have created it instead; only the creator tells
  if (wroteOneRow(results[insertIndex])) {
    ctx.waitUntil(notifyTransactionEvent(
      ctx.env,
      {
        type: "created",
        transaction: row,
        active: row.status === "active",
        vouchCount: row.vouch_count,
      },
      createdByUserId,
      new URL(ctx.request.url).origin,
      Date.now(),
    ));
  }

  return respond(row, balances);
});

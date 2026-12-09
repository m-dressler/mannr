import {
  parseTransactionDirection,
  type TransactionDirection,
} from "@lib/common/transactionDirection.ts";
import {
  toTransactionView,
  TRANSACTION_VIEW_SQL,
  type TransactionViewRow,
} from "@lib/server/transaction/view.ts";
import { BankData } from "../../../+types.ts";

/**
 * SQL condition selecting a user's transactions for each direction. Each binds
 * the user id exactly once. Must agree with `getTransactionDirection`.
 */
const DIRECTION_CONDITIONS: Record<TransactionDirection, string> = {
  incoming: "t.recipient_user_id = ?",
  outgoing: "t.sender_user_id = ? AND t.transaction_type = 'transfer'",
};

const isValidUserId = (userId: string | string[]): userId is string =>
  typeof userId === "string" && /^[0-9]+$/.test(userId);

const getUser = async (
  db: D1Database,
  userId: string,
): Promise<Pick<User, "id"> | Error> => {
  const userRaw = await db.prepare("SELECT id FROM users WHERE id == ?")
    .bind(Number(userId))
    .first<Pick<User, "id">>();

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

  const url = new URL(request.url);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20"), 100);
  const offset = parseInt(url.searchParams.get("offset") || "0");
  const direction = parseTransactionDirection(
    url.searchParams.get("direction"),
  );

  const { results } = await env.DB.prepare(
    `${TRANSACTION_VIEW_SQL}
       WHERE ${DIRECTION_CONDITIONS[direction]}
       ORDER BY t.created_at DESC
       LIMIT ? OFFSET ?`,
  ).bind(userRaw.id, limit, offset).all<TransactionViewRow>();

  return Response.json(
    results.map((row) => toTransactionView(row, userRaw.id)),
  );
};

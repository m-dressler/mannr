import { isSelfPenalty } from "./selfPenalty.ts";

/** What of a transaction decides who may vouch for it */
export type VouchedTransaction = {
  transaction_type: "mint" | "transfer";
  delta: number;
  recipient_user_id: number;
  created_by_user_id: number;
  sender_user_id: number | null;
};

/**
 * Whether `voucher` may vouch for `transaction`, its status aside: holding
 * the vouch role (`vouch_mt`) and being party to it in no way, since a
 * vouch vouches for others' word. The loser of a negative mint is the one
 * exception (see {@link isSelfPenalty}): their consent alone approves it.
 * The one rule for the cards, the vouch endpoint and asking for vouches.
 */
export const mayVouchFor = (
  transaction: VouchedTransaction,
  voucher: { userId: number; hasVouchRole: boolean },
): boolean => {
  if (isSelfPenalty(transaction, voucher.userId)) return true;
  const isParty = transaction.recipient_user_id === voucher.userId ||
    transaction.created_by_user_id === voucher.userId ||
    transaction.sender_user_id === voucher.userId;
  return voucher.hasVouchRole && !isParty;
};

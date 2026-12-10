type Env = {
  DB: D1Database;
  KV: KVNamespace;
  APP_SECRET: string;
  RESEND_API_KEY: string;
  /** The VAPID key pushes are signed with: a P-256 private key as JWK JSON */
  VAPID_PRIVATE_KEY: string;
};

type User = {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  mps: number;
  reserved_mps: number;
  roles: number;
  banned_at: number | null;
  /** Bumped by logging out everywhere; see `TokenPayload.sessionVersion` */
  session_version: number;
};

/**
 * A user as every member may see them: no email, roles, reserved balance or
 * session details. `gravatarId` stands in for the email, and `mayVouch`
 * (whether they hold the vouch role) is all their roles tell.
 */
type UiUser =
  & Pick<User, "id" | "first_name" | "last_name" | "mps">
  & { gravatarId: string; banned: boolean; mayVouch: boolean };

type BankMetadata = {
  roles: {
    0: "access_platform";
    1: "transfer_mt";
    2: "vouch_mt";
    3: "invite_user";
    4: "create_mt";
    5: "ban_users";
    6: "revoke_transaction";
  };
  standardTransactions: { [id: string]: [name: string, delta: number] };
  vouchThresholds: Array<
    { minAbsDelta: number; requiredVouches: number }
  >;
  /**
   * Login-streak payouts, ascending by `days`. The last milestone keeps paying
   * every `days` days for as long as the streak lasts.
   */
  streakRewards: Array<{ days: number; mps: number }>;
};

type Transaction = {
  id: number;
  recipient_user_id: number;
  delta: number;
  reason: string;
  transaction_type: "mint" | "transfer";
  sender_user_id: number | null;
  created_by_user_id: number;
  created_at: number;
  status: "pending" | "active" | "revoked";
  required_vouches: number;
  revoked_by_user_id: number | null;
  revoked_at: number | null;
  revoke_reason: string | null;
};

type TransactionVouch = {
  id: number;
  transaction_id: number;
  voucher_user_id: number;
  vouched_at: number;
};

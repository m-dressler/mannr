import type { TokenPayload } from "@lib/server/token.ts";
import md5 from "blueimp-md5";
import { sqlInteger } from "./d1.ts";

/**
 * The logged-in user's own profile, private fields included: only ever sent
 * to that user.
 */
export type UserInfo = Omit<TokenPayload, "sessionVersion"> & {
  gravatarId: string;
  first_name: string;
  last_name: string;
  mps: number;
  reserved_mps: number;
  created_at: number;
  referrer: number | null;
  referrer_name: string | null;
  invited_count: number;
  /** Login streak length, this visit included, so always at least 1 */
  streak_days: number;
  /** Epoch ms of the visit that last advanced the streak */
  streak_at: number | null;
};

/** A row of {@link toViewerSql} */
export type ViewerRow =
  & Pick<
    User,
    | "id"
    | "email"
    | "roles"
    | "first_name"
    | "last_name"
    | "mps"
    | "reserved_mps"
  >
  & {
    created_at: number;
    referrer: number | null;
    streak_days: number;
    streak_at: number | null;
    referrer_first: string | null;
    referrer_last: string | null;
    invited_count: number;
  };

/**
 * Reads the {@link ViewerRow} of user `userId`, inlined (see `sqlInteger`)
 * so it can join a batch
 */
export const toViewerSql = (userId: number): string =>
  `SELECT u.id, u.email, u.roles, u.first_name, u.last_name, u.mps,
          u.reserved_mps, u.created_at, u.referrer, u.streak_days,
          u.streak_at,
          r.first_name AS referrer_first, r.last_name AS referrer_last,
          (SELECT COUNT(*) FROM users WHERE referrer = u.id AND id != u.id)
            AS invited_count
     FROM users u
     LEFT JOIN users r ON r.id = u.referrer
    WHERE u.id = ${sqlInteger(userId)}`;

/** The {@link UserInfo} of a {@link ViewerRow} */
export const toUserInfo = (user: ViewerRow): UserInfo => ({
  email: user.email,
  userId: user.id,
  roles: user.roles,
  gravatarId: md5(user.email),
  first_name: user.first_name,
  last_name: user.last_name,
  mps: user.mps,
  reserved_mps: user.reserved_mps,
  created_at: user.created_at,
  referrer: user.referrer,
  referrer_name: user.referrer_first
    ? `${user.referrer_first} ${user.referrer_last ?? ""}`.trim()
    : null,
  invited_count: user.invited_count,
  // The middleware counts this visit first; this only matters if that failed
  streak_days: Math.max(user.streak_days, 1),
  streak_at: user.streak_at,
});

/**
 * The {@link UserInfo} of user `userId`, read from their row, or `null` if
 * there is none
 */
export const readViewer = async (
  db: D1Database,
  userId: number,
): Promise<UserInfo | null> => {
  const user = await db.prepare(toViewerSql(userId)).first<ViewerRow>();
  return user && toUserInfo(user);
};

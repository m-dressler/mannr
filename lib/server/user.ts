import { hasRole } from "@lib/common/roles.ts";
import md5 from "blueimp-md5";

/**
 * The `users` columns {@link toUiUser} needs, for queries to select
 * explicitly. `email`, `banned_at` and `roles` are read only to derive the
 * public `gravatarId`, `banned` and `mayVouch`; none leaves the server as is.
 */
export const UI_USER_COLUMNS =
  "id, first_name, last_name, mps, email, banned_at, roles";

/** A `users` row as selected with {@link UI_USER_COLUMNS} */
export type UiUserRow = Pick<
  User,
  "id" | "first_name" | "last_name" | "mps" | "email" | "banned_at" | "roles"
>;

/**
 * The public face of a user, as every member may see it. Built field by
 * field, so columns a query selects beyond {@link UI_USER_COLUMNS} (balances
 * reserved, roles, session versions…) can never leak through it.
 */
export const toUiUser = (user: UiUserRow): UiUser => ({
  id: user.id,
  first_name: user.first_name,
  last_name: user.last_name,
  mps: user.mps,
  gravatarId: md5(user.email),
  banned: user.banned_at !== null,
  mayVouch: hasRole(user.roles, "vouch_mt"),
});

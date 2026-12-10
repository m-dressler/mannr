import { STATIC_SHELLS } from "@lib/build/routes.ts";

/**
 * The user page, `/bank/users/<userId>`, in development only: the static
 * shell at `/bank/user/`, whose script reads the user from the URL and
 * renders them from the viewer's synced copy. No database, no templating.
 *
 * In production `_redirects` rewrites these paths to the shell and
 * `_routes.json` leaves them out of Functions, so this never runs there (see
 * `STATIC_SHELLS` in `lib/build/routes.ts`). cf-page's dev server ignores
 * both files, so without this the path would have no page.
 */
export const onRequestGet: PagesFunction<Env> = ({ env, request }) =>
  env.ASSETS.fetch(
    new URL(STATIC_SHELLS["/bank/users/[userId]"], request.url),
  );

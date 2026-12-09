import { createSessionCookie } from "@lib/server/cookie.ts";
import { BankData } from "../+types.ts";

/**
 * Logs the user out on every device: bumping `session_version` voids every
 * session and login link minted before, this one included. `POST` only, as
 * the `SameSite=Lax` session cookie still rides along on cross-site `GET`s.
 */
export const onRequestPost: PagesFunction<Env, string, BankData> = async (
  { request, env, data },
) => {
  await env.DB.prepare(
    "UPDATE users SET session_version = session_version + 1 WHERE id = ?",
  ).bind(data.token.userId).run();

  return new Response(null, {
    status: 303,
    headers: {
      "Set-Cookie": createSessionCookie("", {
        maxAge: 0,
        hostname: new URL(request.url).hostname,
      }),
      Location: "/bank/login",
    },
  });
};

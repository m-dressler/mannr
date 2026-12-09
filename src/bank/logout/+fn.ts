import { createSessionCookie } from "@lib/server/cookie.ts";
import { BankData } from "../+types.ts";

/**
 * Logs the user out on every device: the middleware rejects any session
 * issued before `sessions_valid_after`, this one included. `POST` only, as
 * the `SameSite=Lax` session cookie still rides along on cross-site `GET`s.
 */
export const onRequestPost: PagesFunction<Env, string, BankData> = async (
  { request, env, data },
) => {
  await env.DB.prepare("UPDATE users SET sessions_valid_after = ? WHERE id = ?")
    .bind(Date.now(), data.token.userId)
    .run();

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

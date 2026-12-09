import { createSessionCookie } from "@lib/server/cookie.ts";
import {
  toUnsubscribeAllStatement,
  toUnsubscribeStatement,
} from "@lib/server/push/subscriptions.ts";
import type { Statement } from "@lib/server/streak.ts";
import { BankData } from "../+types.ts";

/**
 * Logs the user out of this device by clearing its session cookie, and stops
 * pushes to the device whose subscription endpoint the form names as
 * `push_endpoint`. With `everywhere=true`, it logs them out on every device:
 * bumping `session_version` voids every session and login link minted
 * before, and every device of theirs stops getting pushes. `POST` only, as
 * the `SameSite=Lax` session cookie still rides along on cross-site `GET`s.
 */
export const onRequestPost: PagesFunction<Env, string, BankData> = async (
  { request, env, data },
) => {
  // A bodiless POST still logs out this device rather than failing
  const form = await request.formData().catch(() => new FormData());
  const everywhere = form.get("everywhere") === "true";
  const pushEndpoint = form.get("push_endpoint");
  const { userId } = data.token;

  // Ending the sessions comes first and must succeed: once it has, no
  // session is left that could subscribe a device again
  if (everywhere) {
    await env.DB.prepare(
      "UPDATE users SET session_version = session_version + 1 WHERE id = ?",
    ).bind(userId).run();
  }

  const stopPushes: Statement | null = everywhere
    ? toUnsubscribeAllStatement(userId)
    : typeof pushEndpoint === "string" && pushEndpoint
    ? toUnsubscribeStatement(userId, pushEndpoint)
    : null;
  // Pushes failing to stop mustn't keep anyone logged in
  if (stopPushes) {
    try {
      await env.DB.prepare(stopPushes.sql).bind(...stopPushes.params).run();
    } catch (error) {
      console.error("Couldn't stop pushes on logout", error);
    }
  }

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

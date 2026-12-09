import { createSession, isSessionRevoked } from "@lib/server/session.ts";
import { invalidateToken, validateToken } from "@lib/server/token.ts";

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const jwt = url.searchParams.get("t");
  if (!jwt) {
    return Response.json(
      { message: "Missing search param `t`" },
      { status: 400 },
    );
  }

  // Validate token and check if it hasn't been invalidated/used
  const validateResult = await validateToken(jwt, env.APP_SECRET, env.KV);
  if (validateResult instanceof Error) {
    return Response.json({ message: validateResult.message }, { status: 400 });
  }

  const { email, userId, roles, sessionVersion } = validateResult;

  // Immediately invalidate the token to prevent reuse
  await invalidateToken(jwt, env.APP_SECRET, env.KV);

  // Verify user still exists and is active before creating session
  const user = await env.DB.prepare(
    "SELECT * FROM users WHERE id = ? AND email = ?",
  )
    .bind(userId, email)
    .first<User>();

  if (!user) {
    return Response.json({ message: "User doesn't exist" }, { status: 400 });
  }

  // A link sent before the user logged out everywhere is void with the rest
  if (isSessionRevoked(sessionVersion, user.session_version)) {
    return Response.json(
      { message: "This link died when you logged out everywhere" },
      { status: 400 },
    );
  }

  const setCookies = await createSession(
    env.APP_SECRET,
    { email, userId, roles, sessionVersion: user.session_version },
    url.hostname,
    Date.now(),
  );
  return new Response(null, {
    status: 302,
    headers: [
      ...setCookies.map((c): [string, string] => ["Set-Cookie", c]),
      ["Location", "/bank"],
    ],
  });
};

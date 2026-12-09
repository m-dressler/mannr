/// <reference lib="deno.ns" />
import { assertEquals, assertInstanceOf } from "@std/assert";
import { decodeBase64 } from "@std/encoding/base64";
import { jwtVerify } from "jose/jwt/verify";
import { createSessionCookie } from "./cookie.ts";
import {
  createSession,
  isSessionDueForRenewal,
  isSessionRevoked,
  SESSION_RENEW_AFTER_SECONDS,
  withSessionCookie,
} from "./session.ts";
import { SESSION_TOKEN_AGE_DAYS } from "./token.ts";

/** A fixed instant, in epoch seconds like a JWT's `iat` */
const T = Date.UTC(2026, 11, 9, 12) / 1000;
/** A throwaway HS256 key, base64-encoded like `APP_SECRET` */
const SECRET = btoa("a".repeat(32));
const PAYLOAD = { email: "a@b.c", userId: 2, roles: 7, sessionVersion: 3 };

/**
 * The claims of the session token in a `Set-Cookie` value. The signature is
 * checked as of {@link T}, so the verdict doesn't depend on the real clock.
 */
const sessionClaims = async (setCookie: string) => {
  const [, jwt] = setCookie.match(/^session=([^;]+);/) ?? [];
  const { payload } = await jwtVerify(jwt, decodeBase64(SECRET), {
    currentDate: new Date(T * 1000),
  });
  return payload;
};

Deno.test("isSessionDueForRenewal: a session issued just now is left alone", () => {
  assertEquals(isSessionDueForRenewal(T, T * 1000), false);
});

Deno.test("isSessionDueForRenewal: a session is left alone until it's a day old", () => {
  assertEquals(
    isSessionDueForRenewal(T, (T + SESSION_RENEW_AFTER_SECONDS - 1) * 1000),
    false,
  );
});

Deno.test("isSessionDueForRenewal: a session a day old or older is renewed", () => {
  assertEquals(
    isSessionDueForRenewal(T, (T + SESSION_RENEW_AFTER_SECONDS) * 1000),
    true,
  );
  assertEquals(isSessionDueForRenewal(T, (T + 29 * 86_400) * 1000), true);
});

Deno.test("createSession: the token is issued at the given instant", async () => {
  const setCookie = await createSession(SECRET, PAYLOAD, "mannr.org", T * 1000);
  const { iat, nbf } = await sessionClaims(setCookie);

  assertEquals({ iat, nbf }, { iat: T, nbf: T });
});

Deno.test("createSession: the token expires exactly when the cookie does", async () => {
  const setCookie = await createSession(SECRET, PAYLOAD, "mannr.org", T * 1000);
  const [, maxAge] = setCookie.match(/; Max-Age=(\d+)/) ?? [];
  const { exp } = await sessionClaims(setCookie);

  assertEquals(Number(maxAge), SESSION_TOKEN_AGE_DAYS * 86_400);
  assertEquals(exp, T + Number(maxAge));
});

Deno.test("createSession: an instant mid-second is issued at that whole second", async () => {
  // A second boundary between reading `iat` and `exp` must not stretch `exp`
  const setCookie = await createSession(
    SECRET,
    PAYLOAD,
    "mannr.org",
    T * 1000 + 999,
  );
  const { iat, exp } = await sessionClaims(setCookie);

  assertEquals({ iat, exp }, {
    iat: T,
    exp: T + SESSION_TOKEN_AGE_DAYS * 86_400,
  });
});

Deno.test("createSession: the token carries the user's identity, roles and session version", async () => {
  const setCookie = await createSession(SECRET, PAYLOAD, "mannr.org", T * 1000);
  const { email, userId, roles, sessionVersion } = await sessionClaims(
    setCookie,
  );

  assertEquals({ email, userId, roles, sessionVersion }, PAYLOAD);
});

Deno.test("withSessionCookie: sets the session cookie, keeping the rest of the response", async () => {
  const original = new Response("body", {
    status: 201,
    headers: { "Content-Type": "text/plain", "Set-Cookie": "theme=dark" },
  });

  const response = withSessionCookie(original, "session=renewed");

  assertEquals(response.status, 201);
  assertEquals(await response.text(), "body");
  assertEquals(response.headers.get("Content-Type"), "text/plain");
  assertEquals(response.headers.getSetCookie(), [
    "theme=dark",
    "session=renewed",
  ]);
});

Deno.test("withSessionCookie: works on responses whose headers are immutable", () => {
  // Redirects and asset fetches throw on `headers.append`
  const response = withSessionCookie(
    Response.redirect("https://mannr.org/bank", 303),
    "session=renewed",
  );

  assertInstanceOf(response, Response);
  assertEquals(response.headers.getSetCookie(), ["session=renewed"]);
});

Deno.test("withSessionCookie: a session the handler set or cleared itself wins", () => {
  // e.g. logging out: renewing would put the session straight back
  const cleared = createSessionCookie("", { maxAge: 0, hostname: "mannr.org" });
  const original = new Response(null, { headers: { "Set-Cookie": cleared } });

  const response = withSessionCookie(original, "session=renewed");

  assertEquals(response.headers.getSetCookie(), [cleared]);
});

Deno.test("isSessionRevoked: a session minted at the user's current version stands", () => {
  assertEquals(isSessionRevoked(3, 3), false);
});

Deno.test("isSessionRevoked: logging out everywhere revokes sessions minted before", () => {
  assertEquals(isSessionRevoked(3, 4), true);
});

Deno.test("isSessionRevoked: a renewal racing the logout is revoked, however late it signs", () => {
  // It was minted from the version read before the logout bumped it; unlike a
  // timestamp, nothing about when it was signed can make it look newer
  const readBeforeLogout = 0;
  const afterLogout = 1;
  assertEquals(isSessionRevoked(readBeforeLogout, afterLogout), true);
});

Deno.test("isSessionRevoked: a token from before session versions counts as version 0", () => {
  // Sessions live when versions shipped must survive the deploy…
  assertEquals(isSessionRevoked(undefined, 0), false);
  // …but not the next logout everywhere
  assertEquals(isSessionRevoked(undefined, 1), true);
});

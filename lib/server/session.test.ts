/// <reference lib="deno.ns" />
import { assertEquals, assertInstanceOf } from "@std/assert";
import { decodeBase64 } from "@std/encoding/base64";
import { jwtVerify } from "jose/jwt/verify";
import { createSessionCookie, createViewerCookie } from "./cookie.ts";
import {
  clearSession,
  createSession,
  isSessionDueForRenewal,
  isSessionRevoked,
  SESSION_RENEW_AFTER_SECONDS,
  type SessionCookies,
  withSessionCookies,
} from "./session.ts";
import { SESSION_TOKEN_AGE_DAYS } from "./token.ts";

/** A fixed instant, in epoch seconds like a JWT's `iat` */
const T = Date.UTC(2026, 11, 9, 12) / 1000;
/** A throwaway HS256 key, base64-encoded like `APP_SECRET` */
const SECRET = btoa("a".repeat(32));
const PAYLOAD = { email: "a@b.c", userId: 2, roles: 7, sessionVersion: 3 };

/**
 * The claims of the session token in the session's `Set-Cookie` values. The
 * signature is checked as of {@link T}, so the verdict doesn't depend on the
 * real clock.
 */
const sessionClaims = async ([setCookie]: SessionCookies) => {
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
  const [, maxAge] = setCookie[0].match(/; Max-Age=(\d+)/) ?? [];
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

Deno.test("createSession: names the viewer in a readable cookie that lives as long", async () => {
  const [session, viewer] = await createSession(
    SECRET,
    PAYLOAD,
    "mannr.org",
    T * 1000,
  );
  const [, maxAge] = session.match(/; Max-Age=(\d+)/) ?? [];

  assertEquals(
    viewer,
    createViewerCookie("2.3", {
      maxAge: Number(maxAge),
      hostname: "mannr.org",
    }),
  );
});

Deno.test("createSession: both cookies follow the hostname rule", async () => {
  const cookies = await createSession(SECRET, PAYLOAD, "localhost", T * 1000);

  assertEquals(cookies.map((c) => c.includes("Domain=")), [false, false]);
});

Deno.test("clearSession: clears the session and the viewer hint together", () => {
  assertEquals(clearSession("mannr.org"), [
    createSessionCookie("", { maxAge: 0, hostname: "mannr.org" }),
    createViewerCookie("", { maxAge: 0, hostname: "mannr.org" }),
  ]);
});

/** Stand-ins for a renewed session's cookies */
const RENEWED: SessionCookies = ["session=renewed", "bank_viewer=2.3"];

Deno.test("withSessionCookies: sets both session cookies, keeping the rest of the response", async () => {
  const original = new Response("body", {
    status: 201,
    headers: { "Content-Type": "text/plain", "Set-Cookie": "theme=dark" },
  });

  const response = withSessionCookies(original, RENEWED);

  assertEquals(response.status, 201);
  assertEquals(await response.text(), "body");
  assertEquals(response.headers.get("Content-Type"), "text/plain");
  assertEquals(response.headers.getSetCookie(), ["theme=dark", ...RENEWED]);
});

Deno.test("withSessionCookies: works on responses whose headers are immutable", () => {
  // Redirects and asset fetches throw on `headers.append`
  const response = withSessionCookies(
    Response.redirect("https://mannr.org/bank", 303),
    RENEWED,
  );

  assertInstanceOf(response, Response);
  assertEquals(response.headers.getSetCookie(), [...RENEWED]);
});

Deno.test("withSessionCookies: a session the handler set or cleared itself wins", () => {
  // e.g. logging out: renewing would put the session straight back
  const cleared = clearSession("mannr.org");
  const original = new Response(null);
  cleared.forEach((cookie) => original.headers.append("Set-Cookie", cookie));

  const response = withSessionCookies(original, RENEWED);

  assertEquals(response.headers.getSetCookie(), [...cleared]);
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

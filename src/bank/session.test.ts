/// <reference lib="deno.ns" />
/// <reference path="../types.d.ts" />
import pushSubscriptionsSql from "@lib/d1/push_subscriptions.sql" with {
  type: "text",
};
import usersSql from "@lib/d1/users.sql" with { type: "text" };
import { parseCookie } from "@lib/server/cookie.ts";
import {
  clearSession,
  SESSION_RENEW_AFTER_SECONDS,
} from "@lib/server/session.ts";
import {
  createToken,
  SESSION_TOKEN_AGE_DAYS,
  storeValidToken,
  type TokenPayload,
  verifyToken,
} from "@lib/server/token.ts";
import { assert, assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { onRequest as middleware } from "./+middleware.ts";
import type { BankData } from "./+types.ts";
import { onRequestGet as loginWithLink } from "./login/token/+fn.ts";
import { onRequestPost as logout } from "./logout/+fn.ts";

/** The instant the clock is pinned to, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
/** A throwaway HS256 key, base64-encoded like `APP_SECRET` */
const SECRET = btoa("a".repeat(32));
const ORIGIN = "https://mannr.org";
/** The subject: a made-up user, seeded with `session_version` 1 */
const SUBJECT = { email: "subject@example.com", userId: 99, roles: 7 };
const LIVE_VERSION = 1;

/**
 * The `Set-Cookie` values that drop the session and the viewer hint, as
 * every handler builds them
 */
const CLEARED = [...clearSession("mannr.org")];
/** The viewer hint naming {@link SUBJECT} at {@link LIVE_VERSION} */
const VIEWER = `${SUBJECT.userId}.${LIVE_VERSION}`;

/**
 * A D1 binding over in-memory SQLite. It covers only the calls the handlers
 * under test make: `prepare(…).bind(…)` then `first()` or `run()`.
 */
const fakeD1 = (db: DatabaseSync) => {
  const statement = (sql: string, params: SQLInputValue[]) => ({
    bind: (...values: SQLInputValue[]) => statement(sql, values),
    first: () => Promise.resolve(db.prepare(sql).get(...params) ?? null),
    run: () =>
      Promise.resolve({
        success: true,
        results: [],
        meta: { changes: Number(db.prepare(sql).run(...params).changes) },
      }),
  });
  return { prepare: (sql: string) => statement(sql, []) };
};

/** A KV binding over a `Map`, covering only `get`, `put` and `delete` */
const fakeKV = () => {
  const store = new Map<string, string>();
  return {
    get: (key: string) => Promise.resolve(store.get(key) ?? null),
    put: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
    delete: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
  };
};

/**
 * A fresh database holding {@link SUBJECT} and the `Env` over it. The
 * subject's streak was counted at {@link NOW}, so visiting writes nothing
 * to it.
 *
 * The fakes implement only the sliver of D1 and KV the handlers use, so the
 * cast to the full bindings is unchecked: a handler that starts calling more
 * fails these tests with a `TypeError` rather than at compile time.
 */
const setup = () => {
  const db = new DatabaseSync(":memory:");
  db.exec(usersSql);
  db.exec(pushSubscriptionsSql);
  db.prepare(
    `INSERT INTO users (id, created_at, email, first_name, last_name, roles,
                        referrer, streak_days, streak_at, session_version)
     VALUES (?, ?, ?, 'Test', 'Subject', ?, 0, 1, ?, ?)`,
  ).run(
    SUBJECT.userId,
    NOW,
    SUBJECT.email,
    SUBJECT.roles,
    NOW,
    LIVE_VERSION,
  );
  const env = {
    DB: fakeD1(db) as unknown as D1Database,
    KV: fakeKV() as unknown as KVNamespace,
    APP_SECRET: SECRET,
    RESEND_API_KEY: "",
    VAPID_PRIVATE_KEY: "",
    ASSETS: { fetch },
  };
  return { db, env };
};

/**
 * The context a Pages Function is called with, around `request`. The cast
 * claims the `cf` properties Cloudflare attaches to incoming requests; the
 * handlers under test never read them.
 */
const context = <Data extends Record<string, unknown>>(
  { request, env, data, next = () => Promise.resolve(new Response("ok")) }: {
    request: Request;
    env: ReturnType<typeof setup>["env"];
    data: Data;
    next?: () => Promise<Response>;
  },
) => ({
  request: request as Request<unknown, IncomingRequestCfProperties>,
  env,
  data,
  next,
  functionPath: "",
  params: {},
  waitUntil: () => {},
  passThroughOnException: () => {},
});

/** A session JWT for {@link SUBJECT} at `sessionVersion`, issued at `iat` (epoch ms) */
const sessionToken = (sessionVersion: number, iat = NOW) =>
  createToken(
    SECRET,
    SESSION_TOKEN_AGE_DAYS * 86_400,
    { ...SUBJECT, sessionVersion },
    iat,
  );

/**
 * Calls the `/bank` middleware for `/bank/me` with `token` as the session
 * and `viewer` as the viewer hint, which is left out if `null`
 */
const visit = async (
  env: ReturnType<typeof setup>["env"],
  token: string,
  viewer: string | null = VIEWER,
) => {
  const nextCalls: Request[] = [];
  const request = new Request(`${ORIGIN}/bank/me`, {
    headers: {
      Cookie: viewer === null
        ? `session=${token}`
        : `session=${token}; bank_viewer=${viewer}`,
    },
  });
  const response = await middleware(context({
    request,
    env,
    data: {},
    next: () => {
      nextCalls.push(request);
      return Promise.resolve(new Response("ok"));
    },
  }));
  return { response, nextCalls: nextCalls.length };
};

/**
 * The values of the `session` and `bank_viewer` cookies `response` sets,
 * failing unless it sets exactly those two
 */
const setCookies = (response: Response) => {
  const [session, viewer] = response.headers.getSetCookie()
    .map((cookie) => parseCookie(cookie.split(";")[0]));
  assertEquals([session, viewer].flatMap(Object.keys), [
    "session",
    "bank_viewer",
  ]);
  return { session: session.session, viewer: viewer.bank_viewer };
};

/** The live `session_version` of {@link SUBJECT} */
const liveVersion = (db: DatabaseSync) =>
  db.prepare("SELECT session_version FROM users WHERE id = ?")
    .get(SUBJECT.userId)?.session_version;

Deno.test("middleware: a session from before logging out everywhere is turned away", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { response, nextCalls } = await visit(
    env,
    await sessionToken(LIVE_VERSION - 1),
  );

  assertEquals(response.status, 302);
  assertEquals(response.headers.get("Location"), "/bank/login");
  assertEquals(response.headers.getSetCookie(), CLEARED);
  assertEquals(nextCalls, 0);
});

Deno.test("middleware: a session at the live version gets through untouched", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { response, nextCalls } = await visit(
    env,
    await sessionToken(LIVE_VERSION),
  );

  assertEquals(response.status, 200);
  assertEquals(response.headers.getSetCookie(), []);
  assertEquals(nextCalls, 1);
});

Deno.test("middleware: a session a day old is swapped for a fresh one", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { response, nextCalls } = await visit(
    env,
    await sessionToken(LIVE_VERSION, NOW - SESSION_RENEW_AFTER_SECONDS * 1000),
  );

  assertEquals(nextCalls, 1);
  const { session, viewer } = setCookies(response);
  const renewed = await verifyToken(session, SECRET);
  assert(!(renewed instanceof Error), String(renewed));
  assertEquals(renewed.payload.iat, NOW / 1000);
  assertEquals(renewed.payload.sessionVersion, LIVE_VERSION);
  assertEquals(viewer, VIEWER);
});

Deno.test("middleware: a session without the viewer hint gets both cookies anew", async () => {
  // e.g. a session from before the hint existed: without it, pages would
  // take the viewer for logged out
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { response, nextCalls } = await visit(
    env,
    await sessionToken(LIVE_VERSION),
    null,
  );

  assertEquals(nextCalls, 1);
  const { session, viewer } = setCookies(response);
  assert(!(await verifyToken(session, SECRET) instanceof Error));
  assertEquals(viewer, VIEWER);
});

Deno.test("middleware: a viewer hint naming someone else is replaced", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const { response } = await visit(
    env,
    await sessionToken(LIVE_VERSION),
    "5.0",
  );

  assertEquals(setCookies(response).viewer, VIEWER);
});

/** Calls the magic-link route with a fresh link for {@link SUBJECT} at `sessionVersion` */
const followLink = async (
  env: ReturnType<typeof setup>["env"],
  sessionVersion: number,
) => {
  const payload: TokenPayload = { ...SUBJECT, sessionVersion };
  const link = await createToken(SECRET, 15 * 60, payload, NOW);
  await storeValidToken(link, SECRET, env.KV);
  return loginWithLink(context({
    request: new Request(`${ORIGIN}/bank/login/token?t=${link}`),
    env,
    data: {},
  }));
};

Deno.test("login link: a link sent before logging out everywhere mints no session", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const response = await followLink(env, LIVE_VERSION - 1);

  assertEquals(response.status, 400);
  assertEquals(response.headers.getSetCookie(), []);
});

Deno.test("login link: a link at the live version mints a session", async () => {
  using _time = new FakeTime(NOW);
  const { env } = setup();

  const response = await followLink(env, LIVE_VERSION);

  assertEquals(response.status, 302);
  assertEquals(response.headers.get("Location"), "/bank");
  const { session, viewer } = setCookies(response);
  assert(session);
  assertEquals(viewer, VIEWER);
});

/** Calls the logout route as {@link SUBJECT}, posting `body` if given */
const logOut = (env: ReturnType<typeof setup>["env"], body?: string) =>
  logout(context<BankData>({
    request: new Request(`${ORIGIN}/bank/logout`, {
      method: "POST",
      ...body && {
        body,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      },
    }),
    env,
    data: { token: { ...SUBJECT, sessionVersion: LIVE_VERSION } },
  }));

Deno.test("logout: everywhere=true bumps the session version and clears the cookie", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  const response = await logOut(env, "everywhere=true");

  assertEquals(liveVersion(db), LIVE_VERSION + 1);
  assertEquals(response.status, 303);
  assertEquals(response.headers.get("Location"), "/bank/login");
  assertEquals(response.headers.getSetCookie(), CLEARED);
});

Deno.test("logout: a bodiless POST logs out only this device", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  const response = await logOut(env);

  assertEquals(liveVersion(db), LIVE_VERSION);
  assertEquals(response.status, 303);
  assertEquals(response.headers.getSetCookie(), CLEARED);
});

/** Subscribes `endpoint` to pushes for `userId`, straight in the database */
const subscribe = (db: DatabaseSync, userId: number, endpoint: string) =>
  db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, 'p256dh', 'auth', ?)`,
  ).run(userId, endpoint, NOW);

/** The endpoints push subscriptions are stored for, in insertion order */
const subscribedEndpoints = (db: DatabaseSync) =>
  db.prepare("SELECT endpoint FROM push_subscriptions ORDER BY id").all()
    .map((row) => row.endpoint);

const PHONE = "https://web.push.apple.com/phone";
const LAPTOP = "https://fcm.googleapis.com/fcm/send/laptop";
/** A seeded user other than {@link SUBJECT} */
const OTHER_USER_ID = 2;

Deno.test("logout: everywhere=true stops pushes to all the subject's devices", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  const OTHERS = "https://web.push.apple.com/someone-else";
  subscribe(db, SUBJECT.userId, PHONE);
  subscribe(db, SUBJECT.userId, LAPTOP);
  subscribe(db, OTHER_USER_ID, OTHERS);

  await logOut(env, "everywhere=true");

  assertEquals(subscribedEndpoints(db), [OTHERS]);
});

Deno.test("logout: this device stops pushes to the device it names, only", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  subscribe(db, SUBJECT.userId, PHONE);
  subscribe(db, SUBJECT.userId, LAPTOP);

  await logOut(env, `push_endpoint=${encodeURIComponent(LAPTOP)}`);

  assertEquals(subscribedEndpoints(db), [PHONE]);
  assertEquals(liveVersion(db), LIVE_VERSION);
});

Deno.test("logout: naming another user's device doesn't stop their pushes", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  subscribe(db, OTHER_USER_ID, PHONE);

  await logOut(env, `push_endpoint=${encodeURIComponent(PHONE)}`);

  assertEquals(subscribedEndpoints(db), [PHONE]);
});

Deno.test("logout: everywhere=true ends sessions even if stopping pushes fails", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  // e.g. deployed before the push migration, or a one-off D1 error
  db.exec("DROP TABLE push_subscriptions");

  const response = await logOut(env, "everywhere=true");

  assertEquals(liveVersion(db), LIVE_VERSION + 1);
  assertEquals(response.status, 303);
  assertEquals(response.headers.getSetCookie(), CLEARED);
});

Deno.test("logout: this device logs out even if stopping its pushes fails", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  db.exec("DROP TABLE push_subscriptions");

  const response = await logOut(
    env,
    `push_endpoint=${encodeURIComponent(PHONE)}`,
  );

  assertEquals(response.status, 303);
  assertEquals(response.headers.getSetCookie(), CLEARED);
});

/// <reference lib="deno.ns" />
/// <reference path="../types.d.ts" />
import {
  assertVersionedWrite,
  fakeD1,
  setupDb,
} from "@lib/server/testing/d1.ts";
import { assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import type { DatabaseSync } from "node:sqlite";
import type { BankData } from "./+types.ts";
import { onRequestPost as invite } from "./api/invite/+fn.ts";
import { onRequestPost as logout } from "./logout/+fn.ts";
import { onRequestPost as ban } from "./api/users/[userId]/ban/+fn.ts";
import { onRequestPost as unban } from "./api/users/[userId]/unban/+fn.ts";

/** The instant the clock is pinned to, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
const ORIGIN = "https://mannr.org";

/** Seeded users (see `lib/d1/users.sql`): the admin holds every role */
const ADMIN = { userId: 1, email: "m@dressler.co", roles: 127 };
const SELINA = 3;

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
 * A fresh database and the `Env` over it. `SKIP_AUTH_EMAIL` keeps the invite
 * from emailing. The fakes implement only what the handlers call, so the
 * casts are unchecked: a handler calling more fails with a `TypeError`.
 */
const setup = () => {
  const db = setupDb();
  const env = {
    DB: fakeD1(db) as unknown as D1Database,
    KV: fakeKV() as unknown as KVNamespace,
    APP_SECRET: btoa("a".repeat(32)),
    RESEND_API_KEY: "",
    VAPID_PRIVATE_KEY: "",
    SKIP_AUTH_EMAIL: "TRUE",
    ASSETS: { fetch },
  };
  return { db, env };
};

/** Posts `form` to `handler` at `path` as the admin, asking for JSON */
const post = <Params extends string>(
  handler: PagesFunction<Env, Params, BankData>,
  { env, path, params, form = {} }: {
    env: ReturnType<typeof setup>["env"];
    path: string;
    params: Record<Params, string>;
    form?: Record<string, string>;
  },
) =>
  handler({
    request: new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams(form),
    }) as Request<unknown, IncomingRequestCfProperties>,
    env,
    data: { token: { ...ADMIN, sessionVersion: 0 } },
    params,
    next: () => Promise.resolve(new Response("next", { status: 404 })),
    functionPath: "",
    waitUntil: () => {},
    passThroughOnException: () => {},
  });

const banOf = (db: DatabaseSync, id: number) =>
  db.prepare("SELECT banned_at FROM users WHERE id = ?").get(id)?.banned_at;

Deno.test("ban: stamps the banned user", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  await assertVersionedWrite(
    db,
    () =>
      post(ban, {
        env,
        path: `/bank/api/users/${SELINA}/ban`,
        params: { userId: String(SELINA) },
      }),
    { users: [SELINA] },
  );
  assertEquals(banOf(db, SELINA), NOW / 1000);
});

Deno.test("unban: stamps the unbanned user", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();
  db.prepare("UPDATE users SET banned_at = ? WHERE id = ?").run(NOW, SELINA);

  await assertVersionedWrite(
    db,
    () =>
      post(unban, {
        env,
        path: `/bank/api/users/${SELINA}/unban`,
        params: { userId: String(SELINA) },
      }),
    { users: [SELINA] },
  );
  assertEquals(banOf(db, SELINA), null);
});

Deno.test("invite: stamps the invited user", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  await assertVersionedWrite(
    db,
    () =>
      post(invite, {
        env,
        path: "/bank/api/invite",
        params: {},
        form: {
          first_name: "New",
          last_name: "Member",
          email: "new@example.com",
        },
      }),
    { users: [7] },
  );
  assertEquals(
    db.prepare("SELECT email FROM users WHERE id = 7").get()?.email,
    "new@example.com",
  );
});

Deno.test("logout everywhere: stamps the user whose sessions it ends", async () => {
  using _time = new FakeTime(NOW);
  const { db, env } = setup();

  await assertVersionedWrite(
    db,
    () =>
      post(logout, {
        env,
        path: "/bank/logout",
        params: {},
        form: { everywhere: "true" },
      }),
    { users: [ADMIN.userId] },
  );
});

/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import md5 from "blueimp-md5";
import { fakeD1, setupDb } from "./testing/d1.ts";
import { readViewer } from "./viewer.ts";

/** Seeded users (see `lib/d1/users.sql`) */
const ADMIN = 1;
const SAMUEL = 2;

Deno.test("readViewer: the viewer's private profile, from their row", async () => {
  const db = setupDb();
  db.prepare(
    "UPDATE users SET reserved_mps = 7, streak_days = 4, streak_at = 99 WHERE id = ?",
  ).run(SAMUEL);

  const viewer = await readViewer(
    fakeD1(db) as unknown as D1Database,
    SAMUEL,
  );

  assertEquals(viewer, {
    userId: SAMUEL,
    email: "samuel@sebald.co",
    roles: 31,
    gravatarId: md5("samuel@sebald.co"),
    first_name: "Samuel",
    last_name: "Sebald",
    mps: 1000,
    reserved_mps: 7,
    created_at: 1752855924095,
    referrer: ADMIN,
    referrer_name: "Mauritz Dressler",
    invited_count: 0,
    streak_days: 4,
    streak_at: 99,
  });
});

Deno.test("readViewer: counts invitees but not oneself, and a streak as at least 1", async () => {
  const db = setupDb();

  const viewer = await readViewer(fakeD1(db) as unknown as D1Database, ADMIN);

  assertEquals(viewer?.invited_count, 5);
  assertEquals(viewer?.streak_days, 1);
});

Deno.test("readViewer: null for a user who doesn't exist", async () => {
  const db = setupDb();

  assertEquals(
    await readViewer(fakeD1(db) as unknown as D1Database, 404),
    null,
  );
});

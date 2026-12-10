/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import md5 from "blueimp-md5";
import type { DatabaseSync } from "node:sqlite";
import { setupDb } from "./testing/d1.ts";
import { toUserInfo, toViewerSql, type ViewerRow } from "./viewer.ts";

/** The {@link UserInfo} of user `userId` in `db`, `null` if they don't exist */
const readViewer = (db: DatabaseSync, userId: number) => {
  const row = db.prepare(toViewerSql(userId)).get() as ViewerRow | undefined;
  return row ? toUserInfo(row) : null;
};

/** Seeded users (see `lib/d1/users.sql`) */
const ADMIN = 1;
const SAMUEL = 2;

Deno.test("toUserInfo: the viewer's private profile, from their row", () => {
  const db = setupDb();
  db.prepare(
    "UPDATE users SET reserved_mps = 7, streak_days = 4, streak_at = 99 WHERE id = ?",
  ).run(SAMUEL);

  const viewer = readViewer(db, SAMUEL);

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

Deno.test("toUserInfo: counts invitees but not oneself, and a streak as at least 1", () => {
  const db = setupDb();

  const viewer = readViewer(db, ADMIN);

  assertEquals(viewer?.invited_count, 5);
  assertEquals(viewer?.streak_days, 1);
});

Deno.test("toUserInfo: null for a user who doesn't exist", () => {
  const db = setupDb();

  assertEquals(
    readViewer(db, 404),
    null,
  );
});

/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { navigationDirection } from "./navigationDirection.ts";

Deno.test("navigationDirection: into a user from the leaderboard goes forward", () => {
  assertEquals(navigationDirection("/bank", "/bank/users/2"), "forward");
});

Deno.test("navigationDirection: from a user to the leaderboard goes back", () => {
  assertEquals(navigationDirection("/bank/users/2", "/bank"), "back");
});

Deno.test("navigationDirection: a trailing slash doesn't make a page deeper", () => {
  assertEquals(navigationDirection("/bank/", "/bank"), null);
  assertEquals(navigationDirection("/bank/", "/bank/users/2"), "forward");
});

Deno.test("navigationDirection: between pages as deep, there's no direction", () => {
  assertEquals(navigationDirection("/bank/users/2", "/bank/users/5"), null);
});

Deno.test("navigationDirection: from the profile into a user goes forward", () => {
  assertEquals(navigationDirection("/bank/me", "/bank/users/2"), "forward");
});

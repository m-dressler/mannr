/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { BANK_USER_ID, displayName } from "./displayName.ts";

Deno.test("displayName: a user goes by their first name", () => {
  assertEquals(displayName({ id: 2, first_name: "Samuel" }), "Samuel");
});

Deno.test("displayName: the Bank user is the Bank", () => {
  assertEquals(
    displayName({ id: BANK_USER_ID, first_name: "Bank" }),
    "the Bank",
  );
});

/// <reference lib="deno.ns" />
import { assertEquals, assertThrows } from "@std/assert";
import { sqlInteger } from "./d1.ts";

Deno.test("sqlInteger: writes a safe non-negative integer as it is", () => {
  assertEquals(sqlInteger(0), "0");
  assertEquals(sqlInteger(42), "42");
  assertEquals(sqlInteger(Number.MAX_SAFE_INTEGER), "9007199254740991");
});

Deno.test("sqlInteger: refuses anything else", () => {
  for (const value of [-1, 1.5, NaN, Infinity, 2 ** 53]) {
    assertThrows(() => sqlInteger(value), RangeError, undefined, String(value));
  }
});

/// <reference lib="deno.ns" />
import BANK_METADATA from "@src/bank/meta.json" with { type: "json" };
import { assertEquals } from "@std/assert";
import { reasonText } from "./reason.ts";

Deno.test("reasonText: a standard reason reads as its name", () => {
  assertEquals(reasonText("id:4"), BANK_METADATA.standardTransactions["4"][0]);
});

Deno.test("reasonText: a custom reason reads as written", () => {
  assertEquals(
    reasonText("Carried the couch alone"),
    "Carried the couch alone",
  );
});

Deno.test("reasonText: an unknown standard reason reads as stored", () => {
  assertEquals(reasonText("id:99999"), "id:99999");
});

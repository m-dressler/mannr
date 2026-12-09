/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { formatMpText, toAmountParts } from "./mps.ts";

Deno.test("toAmountParts: a gain is signed plus, the amount grouped", () => {
  assertEquals(toAmountParts(1000, "en-US"), { sign: "+", amount: "1,000" });
});

Deno.test("toAmountParts: a loss is signed minus, the amount without it", () => {
  // The sign goes before the currency, so it can't stay on the number
  assertEquals(toAmountParts(-50, "en-US"), { sign: "-", amount: "50" });
});

Deno.test("toAmountParts: zero has no sign", () => {
  assertEquals(toAmountParts(0, "en-US"), { sign: "", amount: "0" });
});

Deno.test("formatMpText: an amount reads MP, then the number", () => {
  assertEquals(formatMpText(10996, { locale: "en-US" }), "MP 10,996");
});

Deno.test("formatMpText: a signed amount puts the sign before the currency", () => {
  assertEquals(formatMpText(50, { signed: true, locale: "en-US" }), "+MP 50");
  assertEquals(
    formatMpText(-1000, { signed: true, locale: "en-US" }),
    "-MP 1,000",
  );
});

Deno.test("formatMpText: an unsigned amount drops a minus, as a sum moved", () => {
  // "Samuel took MP 50 from you": the direction is in the words
  assertEquals(formatMpText(-50, { locale: "en-US" }), "MP 50");
});

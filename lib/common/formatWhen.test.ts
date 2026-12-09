/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { formatWhen } from "./formatWhen.ts";

/** Wednesday, Dec 9 2026, 18:00 UTC */
const NOW = new Date(Date.UTC(2026, 11, 9, 18));
const US_UTC = { locale: "en-US", timeZone: "UTC" };

Deno.test("formatWhen: today reads as Today with the time", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2026, 11, 9, 9, 14)), NOW, US_UTC),
    "Today 09:14 AM",
  );
});

Deno.test("formatWhen: the day before reads as Yesterday with the time", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2026, 11, 8, 22, 2)), NOW, US_UTC),
    "Yesterday 10:02 PM",
  );
});

Deno.test("formatWhen: earlier this year leaves the year out", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2026, 9, 7, 22, 2)), NOW, US_UTC),
    "Oct 7, 10:02 PM",
  );
});

Deno.test("formatWhen: an earlier year says which", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2025, 11, 31, 22, 2)), NOW, US_UTC),
    "Dec 31, 2025, 10:02 PM",
  );
});

Deno.test("formatWhen: days are counted in the viewer's time zone", () => {
  // 23:30 UTC on Dec 8 is already 00:30 on Dec 9 in Berlin
  const at = new Date(Date.UTC(2026, 11, 8, 23, 30));
  assertEquals(formatWhen(at, NOW, US_UTC), "Yesterday 11:30 PM");
  assertEquals(
    formatWhen(at, NOW, { locale: "en-US", timeZone: "Europe/Berlin" }),
    "Today 12:30 AM",
  );
});

Deno.test("formatWhen: two days ago is a date, not a relative day", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2026, 11, 7, 12)), NOW, US_UTC),
    "Dec 7, 12:00 PM",
  );
});

Deno.test("formatWhen: speaks the viewer's language", () => {
  assertEquals(
    formatWhen(new Date(Date.UTC(2026, 11, 8, 22, 2)), NOW, {
      locale: "de-DE",
      timeZone: "UTC",
    }),
    "Gestern 22:02",
  );
});

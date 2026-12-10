/// <reference lib="deno.ns" />
import { assert, assertEquals } from "@std/assert";
import { countUpValue } from "./countUp.ts";

Deno.test("countUpValue: starts at the old amount", () => {
  assertEquals(countUpValue({ from: 100, to: 150, progress: 0 }), 100);
});

Deno.test("countUpValue: ends exactly on the new amount", () => {
  assertEquals(countUpValue({ from: 100, to: 150, progress: 1 }), 150);
});

Deno.test("countUpValue: progress past the end stays on the new amount", () => {
  assertEquals(countUpValue({ from: 100, to: 150, progress: 1.4 }), 150);
});

Deno.test("countUpValue: eases out, more than halfway at half time", () => {
  const halfway = countUpValue({ from: 0, to: 100, progress: 0.5 });
  assert(halfway > 50 && halfway < 100, `got ${halfway}`);
});

Deno.test("countUpValue: shows whole points only", () => {
  for (let step = 0; step <= 10; step++) {
    const value = countUpValue({ from: 0, to: 7, progress: step / 10 });
    assertEquals(value, Math.round(value));
  }
});

Deno.test("countUpValue: counts down as smoothly, never past either end", () => {
  const values = Array.from(
    { length: 11 },
    (_, step) => countUpValue({ from: 50, to: 10, progress: step / 10 }),
  );
  values.slice(1).forEach((value, i) => assert(value <= values[i]));
  assert(values.every((value) => value <= 50 && value >= 10));
});

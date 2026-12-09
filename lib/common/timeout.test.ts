/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { withTimeout } from "./timeout.ts";

Deno.test("withTimeout: yields what settles in time", async () => {
  using time = new FakeTime();
  const result = withTimeout(
    new Promise((resolve) => setTimeout(() => resolve("ready"), 999)),
    1_000,
    "too slow",
  );
  await time.tickAsync(999);
  assertEquals(await result, "ready");
});

Deno.test("withTimeout: rejects, saying `message`, once `ms` pass unsettled", async () => {
  using time = new FakeTime();
  const result = withTimeout(new Promise(() => {}), 1_000, "too slow");
  const rejected = assertRejects(() => result, Error, "too slow");
  await time.tickAsync(1_000);
  await rejected;
});

Deno.test("withTimeout: passes a rejection on", async () => {
  await assertRejects(
    () => withTimeout(Promise.reject(new Error("broke")), 1_000, "too slow"),
    Error,
    "broke",
  );
});

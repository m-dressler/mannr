/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { formatCursor, parseSince, SYNC_EPOCH, toETag } from "./cursor.ts";

/** A viewer: user 2 at session version 3 */
const VIEWER = { userId: 2, sessionVersion: 3 };

Deno.test("formatCursor: names the epoch, the viewer and the version", () => {
  assertEquals(formatCursor(VIEWER, 42), `${SYNC_EPOCH}.2.3.42`);
});

Deno.test("parseSince: the viewer's own cursor of the current epoch yields its version", () => {
  assertEquals(parseSince(formatCursor(VIEWER, 42), VIEWER), 42);
  assertEquals(parseSince(formatCursor(VIEWER, 0), VIEWER), 0);
});

Deno.test("parseSince: another viewer's cursor means everything", () => {
  // The copy it stands for was someone else's, or from before logging out
  // everywhere
  const otherUser = formatCursor({ ...VIEWER, userId: 5 }, 42);
  const otherSession = formatCursor({ ...VIEWER, sessionVersion: 4 }, 42);

  assertEquals(parseSince(otherUser, VIEWER), 0);
  assertEquals(parseSince(otherSession, VIEWER), 0);
});

Deno.test("parseSince: a missing, malformed or foreign-epoch cursor means everything", () => {
  for (
    const since of [
      null,
      "",
      "42",
      `${SYNC_EPOCH}.42`,
      `${SYNC_EPOCH}.2.3.`,
      `${SYNC_EPOCH}.2.3.-1`,
      `${SYNC_EPOCH}.2.3.4.2`,
      `${SYNC_EPOCH}.2.3.1e3`,
      `${SYNC_EPOCH}.2.3.99999999999999999999`,
      `${SYNC_EPOCH}.2-3.42`,
      `${SYNC_EPOCH + 1}.2.3.42`,
    ]
  ) {
    assertEquals(parseSince(since, VIEWER), 0, String(since));
  }
});

Deno.test("toETag: is the cursor, quoted", () => {
  assertEquals(toETag(VIEWER, 42), `"${formatCursor(VIEWER, 42)}"`);
});

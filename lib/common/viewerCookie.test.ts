/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { readViewerKey, viewerUserId } from "./viewerCookie.ts";

Deno.test("readViewerKey: finds the viewer hint among other cookies", () => {
  assertEquals(readViewerKey("theme=dark; bank_viewer=2.3; x=y"), "2.3");
});

Deno.test("readViewerKey: no viewer hint means no key", () => {
  assertEquals(readViewerKey(""), null);
  assertEquals(readViewerKey("theme=dark"), null);
  // A cookie whose name merely ends the same isn't it
  assertEquals(readViewerKey("not_bank_viewer=2.3"), null);
});

Deno.test("readViewerKey: an emptied viewer hint counts as none", () => {
  assertEquals(readViewerKey("bank_viewer="), null);
});

Deno.test("readViewerKey: tolerates cookies without a value", () => {
  assertEquals(readViewerKey("flag; bank_viewer=2.3"), "2.3");
});

Deno.test("readViewerKey: a hint that isn't valid percent-encoding is read raw", () => {
  assertEquals(readViewerKey("bank_viewer=%E0%A4%A"), "%E0%A4%A");
});

Deno.test("readViewerKey: never throws on malformed cookies", () => {
  assertEquals(readViewerKey("=; ;;%; bank_viewer=2.3; x=%"), "2.3");
});

Deno.test("viewerUserId: is the user-id part of the viewer hint", () => {
  assertEquals(viewerUserId("2.3"), 2);
  assertEquals(viewerUserId("0.0"), 0);
});

Deno.test("viewerUserId: a hint not shaped <userId>.<sessionVersion> names nobody", () => {
  assertEquals(viewerUserId("abc"), null);
  assertEquals(viewerUserId(".3"), null);
  assertEquals(viewerUserId("2"), null);
  assertEquals(viewerUserId("2.x"), null);
});

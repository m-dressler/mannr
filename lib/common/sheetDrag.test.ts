/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { isSheetDismissed } from "./sheetDrag.ts";

const HEIGHT = 400;

Deno.test("isSheetDismissed: a slow drag past a third of the sheet closes it", () => {
  assertEquals(
    isSheetDismissed({ offset: 140, velocity: 0.1, height: HEIGHT }),
    true,
  );
});

Deno.test("isSheetDismissed: a slow drag short of a third springs back", () => {
  assertEquals(
    isSheetDismissed({ offset: 120, velocity: 0.1, height: HEIGHT }),
    false,
  );
});

Deno.test("isSheetDismissed: a quick downward flick closes it however short", () => {
  assertEquals(
    isSheetDismissed({ offset: 30, velocity: 0.8, height: HEIGHT }),
    true,
  );
});

Deno.test("isSheetDismissed: a flick back up keeps it, however far it was dragged", () => {
  assertEquals(
    isSheetDismissed({ offset: 300, velocity: -0.8, height: HEIGHT }),
    false,
  );
});

Deno.test("isSheetDismissed: a tap, no drag, keeps it", () => {
  assertEquals(
    isSheetDismissed({ offset: 0, velocity: 0, height: HEIGHT }),
    false,
  );
});

Deno.test("isSheetDismissed: a twitch, fast but barely moved, keeps it", () => {
  assertEquals(
    isSheetDismissed({ offset: 4, velocity: 0.9, height: HEIGHT }),
    false,
  );
});

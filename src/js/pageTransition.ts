/**
 * Gives a page-to-page view transition its direction (see
 * {@link navigationDirection}), which src/style.css animates as native apps
 * push and pop screens: deeper slides in from the right, back slides out.
 *
 * The incoming page must learn it in `pagereveal`, before its first frame,
 * so the layout loads this with `blocking="render"`. A browser ignoring
 * that may run it too late: navigating then cross-fades, as it would with
 * no direction at all.
 *
 * @module
 */
import { navigationDirection } from "@lib/common/navigationDirection.ts";

addEventListener("pagereveal", ({ viewTransition }) => {
  // Not every browser has the Navigation API: without it, no direction
  const activation = "navigation" in globalThis ? navigation.activation : null;
  if (!viewTransition || !activation?.from?.url || !activation.entry.url) {
    return;
  }
  const direction = navigationDirection(
    new URL(activation.from.url).pathname,
    new URL(activation.entry.url).pathname,
  );
  if (direction) viewTransition.types.add(direction);
});

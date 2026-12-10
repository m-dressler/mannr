/**
 * Opens the modal dialog a `button[data-dialog]` names by id, and closes the
 * one a `button[data-dialog-close]` sits in. Delegated from the document, so
 * buttons rendered after load (history cards) work too.
 * On phones, where dialogs are bottom sheets, dragging one down closes it.
 *
 * @module
 */
import { isSheetDismissed } from "@lib/common/sheetDrag.ts";

document.addEventListener("click", (e) => {
  const closer = e.target instanceof Element
    ? e.target.closest<HTMLButtonElement>("button[data-dialog-close]")
    : null;
  if (closer) return closer.closest("dialog")?.close();

  const button = e.target instanceof Element
    ? e.target.closest<HTMLButtonElement>("button[data-dialog]")
    : null;
  if (!button) return;
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog#" + button.dataset.dialog,
  );
  if (!dialog) return;
  dialog.showModal();
  // Opening focuses the dialog's first field, which on a touch screen
  // pops the keyboard over what the dialog shows. There the dialog itself
  // takes focus instead, in the same task, so no keyboard shows. (An
  // `autofocus` dialog should do this by spec; Chromium ignores it.)
  if (matchMedia("(pointer: coarse)").matches) {
    dialog.tabIndex = -1;
    dialog.focus();
  }
});

/**
 * Below this width dialogs dock as bottom sheets (the `width < 40rem` block
 * in src/style.css), which a downward drag of their header closes
 */
const SHEET_MEDIA = matchMedia("(width < 40rem)");

/**
 * How long, in ms, the finger may rest before letting go for the drag to
 * still count as a flick
 */
const FLICK_WINDOW_MS = 100;

// Swipe down to close: the sheet follows the finger down its header (which
// takes no scrolling, src/style.css), the dimmed page brightening as it
// goes. Let go, it closes or springs back, as isSheetDismissed decides
document.addEventListener("pointerdown", (down) => {
  if (!SHEET_MEDIA.matches || down.button !== 0) return;
  const header = down.target instanceof Element
    ? down.target.closest<HTMLElement>("dialog.modal[open] header")
    : null;
  const dialog = header?.closest("dialog");
  if (!header || !dialog) return;

  const scrim = document.getElementById("modal-blur");
  const { height } = dialog.getBoundingClientRect();
  const startY = down.clientY;
  let offset = 0;
  let velocity = 0;
  let last = { y: startY, t: down.timeStamp };

  header.setPointerCapture(down.pointerId);
  dialog.style.transition = "none";

  const move = (e: PointerEvent) => {
    offset = Math.max(0, e.clientY - startY);
    const dt = e.timeStamp - last.t;
    if (dt > 0) velocity = (e.clientY - last.y) / dt;
    last = { y: e.clientY, t: e.timeStamp };
    dialog.style.translate = `0 ${offset}px`;
    if (scrim) scrim.style.opacity = String(1 - offset / height);
  };

  const end = (e: PointerEvent) => {
    header.removeEventListener("pointermove", move);
    header.removeEventListener("pointerup", end);
    header.removeEventListener("pointercancel", end);
    // Handed back to the stylesheet's transition, the sheet slides on from
    // where the finger left it: down and out, or back up
    dialog.style.transition = "";
    dialog.style.translate = "";
    if (scrim) scrim.style.opacity = "";
    const resting = e.timeStamp - last.t > FLICK_WINDOW_MS;
    if (
      e.type === "pointerup" &&
      isSheetDismissed({ offset, velocity: resting ? 0 : velocity, height })
    ) dialog.close();
  };

  header.addEventListener("pointermove", move);
  header.addEventListener("pointerup", end);
  header.addEventListener("pointercancel", end);
});

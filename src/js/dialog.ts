/**
 * Opens the modal dialog a `button[data-dialog]` names by id. Delegated from
 * the document, so buttons rendered after load (history cards) work too.
 *
 * @module
 */
document.addEventListener("click", (e) => {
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

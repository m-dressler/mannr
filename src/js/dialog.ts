import onDomReady from "@md/on-dom-ready";

onDomReady(() => {
  const dialogButtons = document.querySelectorAll<HTMLButtonElement>(
    "button[data-dialog]",
  );
  dialogButtons.forEach((button) => {
    const dialog = document.querySelector<HTMLDialogElement>(
      "dialog#" + button.dataset.dialog,
    );
    if (!dialog) return;
    button.addEventListener("click", () => {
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
  });
});

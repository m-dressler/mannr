/**
 * Whether a cross-document view transition is still revealing this page.
 * Starting a same-document one meanwhile would cut that one short.
 */
let arriving = false;

// Registered before the first render where the page's script runs in its
// head; a later script misses it, and only risks cutting the reveal short
addEventListener("pagereveal", (e) => {
  const { viewTransition } = e as Event & {
    viewTransition?: ViewTransition | null;
  };
  if (!viewTransition) return;
  arriving = true;
  viewTransition.finished.finally(() => arriving = false);
});

/**
 * Applies `update`, a change to what the page shows, as a view transition:
 * an element whose `view-transition-name` it keeps glides to its new place
 * and size, the rest cross-fades. Applies it at once where the browser has
 * no view transitions, or while the page itself is still transitioning in.
 */
export const withViewTransition = (update: () => void): void => {
  if (arriving || !("startViewTransition" in document)) return update();
  document.startViewTransition(update);
};

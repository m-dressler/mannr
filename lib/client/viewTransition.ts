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
 * How many in-page transitions are under way. While any is, `<html>` is
 * marked `data-in-page-transition`, which src/style.css reads; a count, so
 * one finishing as the next starts leaves the mark on.
 */
let inPage = 0;

/**
 * Applies `update`, a change to what the page shows, as a view transition:
 * an element whose `view-transition-name` it keeps glides to its new place
 * and size, the rest of the page swaps at once (src/style.css). Applies it
 * at once where the browser has no view transitions, or while the page
 * itself is still transitioning in.
 */
export const withViewTransition = (update: () => void): void => {
  if (arriving || !("startViewTransition" in document)) return update();
  const root = document.documentElement;
  inPage++;
  root.dataset.inPageTransition = "";
  document.startViewTransition(update).finished.finally(() => {
    if (--inPage === 0) delete root.dataset.inPageTransition;
  });
};

import "@lib/client/offline.ts";
import { subscribe } from "@lib/client/bankStore.ts";
import { renderStreakFlame } from "@lib/client/renderStreakFlame.ts";
import { replaceProfilePicture } from "@lib/client/replaceProfilePicture.ts";
import { leaderboard, searchUsers } from "@lib/common/bankStore.ts";
import { toGravatarUrl } from "@lib/common/gravatar.ts";
import { withViewTransition } from "@lib/client/viewTransition.ts";
import { HTMLTemplater, TemplateElementMapper } from "@md/html-templater";
import onDomReady from "@md/on-dom-ready";

const LEADER_BOARD_SIZE = 3;

const toRowTemplate = (
  { id, first_name, mps, gravatarId }: UiUser,
): TemplateElementMapper => ({
  a: { href: (v) => v + id },
  img: { src: toGravatarUrl(gravatarId) },
  h4: { textContent: first_name },
  "[data-type=amount]": { textContent: Intl.NumberFormat().format(mps) },
  "[style*=view-transition-name]": {
    style: (v) => ({
      viewTransitionName: v.viewTransitionName + "-" + gravatarId,
    }),
  },
});

onDomReady(() => {
  const leaderboardTemplater = new HTMLTemplater(
    "ol[data-type=leaderboard] template",
  );
  const tableTemplater = new HTMLTemplater(
    "table[data-type=user-list] template",
  );
  const tableEl = document.querySelector<HTMLTableElement>(
    "table[data-type=user-list]",
  )!;
  const searchInput = document.querySelector<HTMLInputElement>(
    "#user-search",
  )!;
  const emptyState = document.querySelector<HTMLElement>("#user-list-empty")!;
  const hideOnSearch = document.querySelectorAll<HTMLElement>(
    "[data-hide-on-search]",
  );

  /** Every user, richest first, as last synced; empty until then */
  let ranked: UiUser[] = [];

  /**
   * Renders `users` with `templater`, which renders a blank instance for
   * none at all
   */
  const renderRows = (templater: HTMLTemplater, users: UiUser[]) => {
    if (users.length > 0) templater.instantiate(users.map(toRowTemplate));
  };

  /** Renders the podium and the list, or the search's matches alone */
  const render = () => {
    const query = searchInput.value.trim();
    leaderboardTemplater.clear();
    tableTemplater.clear();
    hideOnSearch.forEach((el) => {
      el.style.display = query ? "none" : "";
    });

    if (query) {
      // Search mode: skip the podium, every match is a row
      const matches = searchUsers(ranked, query);
      renderRows(tableTemplater, matches);
      emptyState.style.display = matches.length === 0 ? "block" : "none";
      tableEl.style.display = matches.length === 0 ? "none" : "";
      return;
    }
    renderRows(leaderboardTemplater, ranked.slice(0, LEADER_BOARD_SIZE));
    renderRows(tableTemplater, ranked.slice(LEADER_BOARD_SIZE));
    emptyState.style.display = "none";
    tableEl.style.display = "";
  };

  searchInput.addEventListener("input", render);
  // Add `/` ambient search focus listener
  addEventListener("keydown", (e) => {
    if (
      e.key === "/" && e.target instanceof HTMLElement &&
      !e.target.matches("input, textarea, [contenteditable='true']")
    ) {
      e.preventDefault();
      searchInput.focus();
    }
  });

  // A new copy animates once there's a ranking on screen: whoever moves
  // up or down glides there by their named avatar, name and balance.
  // Searching stays instant, keystroke by keystroke
  subscribe((store) => {
    const hadRanking = ranked.length > 0;
    ranked = leaderboard(store);
    if (hadRanking) withViewTransition(render);
    else render();
  });
});

replaceProfilePicture();
renderStreakFlame();

import { toAmountParts } from "@lib/common/mps.ts";
import DOMReadyPromise from "@md/dom-ready-promise";
import { HTMLTemplater } from "@md/html-templater";
import { STREAK_REWARDS } from "../common/streak.ts";
import { subscribe } from "./bankStore.ts";

/**
 * Shows the viewer's streak on the header flame (`[data-type="streak-flame"]`)
 * and lists the payout milestones from meta.json in its info dialog.
 */
export const renderStreakFlame = async () => {
  await DOMReadyPromise;

  const flame = document.querySelector<HTMLElement>(
    '[data-type="streak-flame"]',
  );
  if (!flame) return;

  new HTMLTemplater("#streak-reward-list template").instantiate(
    STREAK_REWARDS.map(({ days, mps }) => ({
      "[data-type=day]": { textContent: (v: string) => `${v} ${days}` },
      "[data-type=amount]": { textContent: toAmountParts(mps).amount },
    })),
  );

  const repeat = document.getElementById("streak-reward-repeat");
  const last = STREAK_REWARDS[STREAK_REWARDS.length - 1];
  if (repeat?.textContent) {
    repeat.textContent = repeat.textContent
      .replace("[DAYS]", String(last.days))
      .replace("[MPS]", String(last.mps));
  }

  subscribe(({ viewer }) => {
    flame.querySelector('[data-type="streak-count"]')!.textContent = String(
      viewer.streak_days,
    );
    flame.hidden = false;
  });
};

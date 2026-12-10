/**
 * The whole amount to show `progress` of the way (0 to 1, clamped) through
 * counting from `from` to `to`. It eases out, as a native counter does:
 * quick at first, settling onto the new amount.
 */
export const countUpValue = (
  { from, to, progress }: { from: number; to: number; progress: number },
): number => {
  const t = Math.min(Math.max(progress, 0), 1);
  /** Ease-out cubic: covers most of the way early, slows into the end */
  const eased = 1 - (1 - t) ** 3;
  return Math.round(from + (to - from) * eased);
};

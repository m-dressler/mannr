/** A share of the sheet's height that, dragged past and let go, closes it */
const DISMISS_SHARE = 1 / 3;

/** Downward speed, in px/ms, at which letting go is a flick that closes it */
const FLICK_VELOCITY = 0.5;

/** Least drag, in px, for a flick to count: less is a tap that twitched */
const FLICK_MIN_OFFSET = 10;

/**
 * Whether letting go of a bottom sheet dragged down by `offset` px, moving
 * at `velocity` px/ms (positive downwards) when let go, closes it rather
 * than springing it back. A flick closes it however short, as native
 * sheets do; moving back up when let go keeps it, however far it went.
 */
export const isSheetDismissed = (
  { offset, velocity, height }: {
    offset: number;
    velocity: number;
    height: number;
  },
): boolean => {
  if (velocity < 0) return false;
  if (velocity >= FLICK_VELOCITY && offset >= FLICK_MIN_OFFSET) return true;
  return offset > height * DISMISS_SHARE;
};

/**
 * Which way a navigation goes in the app's hierarchy, which mirrors its
 * paths: `forward` into a deeper page (a user from the leaderboard), `back`
 * out to a shallower one, as native apps push and pop screens.
 */
export type NavigationDirection = "forward" | "back";

/** How deep `pathname` is: its non-empty segments, a trailing slash aside */
const depthOf = (pathname: string): number =>
  pathname.split("/").filter(Boolean).length;

/**
 * The {@link NavigationDirection} from `fromPathname` to `toPathname`, or
 * `null` between pages as deep, which have no way to go
 */
export const navigationDirection = (
  fromPathname: string,
  toPathname: string,
): NavigationDirection | null => {
  const from = depthOf(fromPathname);
  const to = depthOf(toPathname);
  return to > from ? "forward" : to < from ? "back" : null;
};

/**
 * The viewer hint: a readable cookie naming whose session is live, so
 * scripts can tell without seeing the HttpOnly session itself.
 *
 * @module
 */
import { parseCookie } from "./cookie.ts";

/**
 * Name of the readable cookie that names who the session belongs to, as
 * `<userId>.<sessionVersion>`. The server sets and clears it together with
 * the HttpOnly `session` cookie, so scripts can tell whose session is live
 * without seeing the session itself.
 */
export const VIEWER_COOKIE = "bank_viewer";

/**
 * The value of the {@link VIEWER_COOKIE} in `cookies` (as in
 * `document.cookie`), or `null` if it is missing or emptied.
 */
export const readViewerKey = (cookies: string): string | null =>
  parseCookie(cookies)[VIEWER_COOKIE] || null;

/**
 * The id of the user a viewer hint (`<userId>.<sessionVersion>`) names, or
 * `null` if `viewerKey` isn't shaped like one
 */
export const viewerUserId = (viewerKey: string): number | null => {
  const match = viewerKey.match(/^(\d+)\.\d+$/);
  return match ? Number(match[1]) : null;
};

/**
 * What a push notification shows: its text, the page a tap opens (an
 * absolute `http(s)` URL) and an optional tag, under which a later
 * notification replaces this one instead of stacking.
 */
export type PushNotification = {
  title: string;
  body: string;
  navigate: string;
  tag?: string;
};

/**
 * A push message as the server sends it and the service worker reads it:
 * WebKit's Declarative Web Push format. iOS 18.4+ Home Screen apps show it
 * without running any JavaScript; elsewhere the service worker shows it.
 */
export type PushMessage = { web_push: 8030; notification: PushNotification };

/**
 * The most characters of a notification's title and body that get sent.
 * Text can be user-written (reasons) and a push carries at most ~4 kB, so
 * longer text is cut rather than the whole push failing. Even in the worst
 * case (characters JSON escapes to 6 bytes each) both together stay well
 * within one push.
 */
export const MAX_TITLE_CHARACTERS = 100;
/** See {@link MAX_TITLE_CHARACTERS} */
export const MAX_BODY_CHARACTERS = 300;

/**
 * `text` cut to at most `max` characters, ending in "…" when cut. Counts
 * code points, so it never splits a character such as an emoji in half.
 */
const truncate = (text: string, max: number): string => {
  const characters = [...text];
  return characters.length <= max
    ? text
    : `${characters.slice(0, max - 1).join("")}…`;
};

/**
 * Wraps `notification` as a {@link PushMessage}, its title and body cut to
 * {@link MAX_TITLE_CHARACTERS} and {@link MAX_BODY_CHARACTERS}
 */
export const toPushMessage = (notification: PushNotification): PushMessage => ({
  web_push: 8030,
  notification: {
    ...notification,
    title: truncate(notification.title, MAX_TITLE_CHARACTERS),
    body: truncate(notification.body, MAX_BODY_CHARACTERS),
  },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isWebUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
};

/**
 * The notification in a push message's parsed JSON, or `null` if it isn't a
 * well-formed {@link PushMessage}. A tap navigates to `navigate`, so anything
 * but a web URL there is refused.
 */
export const parsePushMessage = (data: unknown): PushNotification | null => {
  if (!isRecord(data) || data.web_push !== 8030) return null;
  const { notification } = data;
  if (
    !isRecord(notification) ||
    typeof notification.title !== "string" ||
    typeof notification.body !== "string" ||
    !isWebUrl(notification.navigate) ||
    (notification.tag !== undefined && typeof notification.tag !== "string")
  ) return null;

  const { title, body, navigate, tag } = notification;
  return tag === undefined
    ? { title, body, navigate }
    : { title, body, navigate, tag };
};

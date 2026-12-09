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

/** Wraps `notification` as a {@link PushMessage} */
export const toPushMessage = (notification: PushNotification): PushMessage => ({
  web_push: 8030,
  notification,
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

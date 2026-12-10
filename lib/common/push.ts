/**
 * What a push notification shows: its text, the page a tap opens (an
 * absolute `http(s)` URL) and an optional tag, under which a later
 * notification replaces this one instead of stacking.
 *
 * `quietWithin` (seconds, with a tag) rate-limits alerts on the receiving
 * device: one arriving that soon after the last that alerted under its tag
 * shows without sound or vibration (see {@link isQuiet}). Nothing else
 * stops a user-triggered push from being sent again and again.
 */
export type PushNotification = {
  title: string;
  body: string;
  navigate: string;
  tag?: string;
  quietWithin?: number;
};

/**
 * A push message as the server sends it and the service worker reads it:
 * WebKit's Declarative Web Push format. iOS 18.4+ Home Screen apps can show
 * it without running any JavaScript; elsewhere the service worker shows it.
 *
 * `mutable` asks iOS to run the worker's `push` handler all the same, so
 * open pages hear the doorbell (see {@link showAndRing}); should the worker
 * show no notification, iOS shows the message's own, as the worker lets it
 * (tapping it navigates natively). Unverified on a device: per WebKit's
 * description of the format, not yet seen on an iPhone.
 */
export type PushMessage = {
  web_push: 8030;
  mutable: true;
  notification: PushNotification;
};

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
  mutable: true,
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
 * well-formed {@link PushMessage} (with `mutable` or without). A tap
 * navigates to `navigate`, so anything but a web URL there is refused.
 */
export const parsePushMessage = (data: unknown): PushNotification | null => {
  if (!isRecord(data) || data.web_push !== 8030) return null;
  const { notification } = data;
  if (
    !isRecord(notification) ||
    typeof notification.title !== "string" ||
    typeof notification.body !== "string" ||
    !isWebUrl(notification.navigate) ||
    (notification.tag !== undefined && typeof notification.tag !== "string") ||
    (notification.quietWithin !== undefined &&
      !(typeof notification.quietWithin === "number" &&
        Number.isFinite(notification.quietWithin) &&
        notification.quietWithin > 0))
  ) return null;

  const { title, body, navigate, tag, quietWithin } = notification;
  return {
    title,
    body,
    navigate,
    ...(tag !== undefined && { tag }),
    ...(quietWithin !== undefined && { quietWithin }),
  };
};

/**
 * Whether a notification asking to stay quiet for `quietWithin` seconds
 * after the last alert under its tag, which was at `lastAlertAt` (epoch
 * ms, `null` if never), arrives within that spell at `now` (epoch ms), so
 * it shows silently. See {@link PushNotification}.
 */
export const isQuiet = (
  { quietWithin, lastAlertAt, now }: {
    quietWithin: number | undefined;
    lastAlertAt: number | null;
    now: number;
  },
): boolean =>
  quietWithin !== undefined && lastAlertAt !== null &&
  now - lastAlertAt < quietWithin * 1000;

/**
 * The doorbell: what the service worker posts every open bank page when a
 * push arrives, telling it something changed. It carries no data; the page
 * syncs as it always does.
 */
export const SYNC_MESSAGE = { type: "bank:sync" } as const;
/** See {@link SYNC_MESSAGE} */
export type SyncMessage = typeof SYNC_MESSAGE;

/** Whether a message posted to a page is the {@link SYNC_MESSAGE} doorbell */
export const isSyncMessage = (data: unknown): data is SyncMessage =>
  isRecord(data) && data.type === SYNC_MESSAGE.type;

/** An open page the service worker can post a message to */
type OpenPage = { postMessage(message: SyncMessage): void };

/**
 * Rings the doorbell of every page `windows` yields, each on its own: a
 * page failing to be rung (closing, say) is logged and the others still are
 */
const ring = async (windows: () => Promise<readonly OpenPage[]>) => {
  const pages = await windows().catch((error) => {
    console.warn("Couldn't find the open pages", error);
    return [];
  });
  for (const page of pages) {
    try {
      page.postMessage(SYNC_MESSAGE);
    } catch (error) {
      console.warn("Couldn't ring an open page", error);
    }
  }
};

/**
 * What the service worker does with a push: rings the doorbell of every
 * open page `windows` yields, so they sync at once, and `show`s its
 * notification unless `browserShows` its own.
 *
 * A Declarative Web Push message proposes its notification to the browser,
 * which shows it unless the worker shows another in its place (iOS 18.4+,
 * for a `mutable` message; per the Push API and WebKit, unverified on a
 * device). The browser's own keeps native tap navigation, so the worker
 * leaves it be. Elsewhere it's the worker's to show.
 *
 * Neither step waits on the other: the notification shows even if ringing
 * fails, and a notification that fails to show still fails the push.
 */
export const showAndRing = async ({ browserShows, show, windows }: {
  browserShows: boolean;
  show: () => Promise<void>;
  windows: () => Promise<readonly OpenPage[]>;
}): Promise<void> => {
  const [shown] = await Promise.allSettled([
    browserShows ? Promise.resolve() : show(),
    ring(windows),
  ]);
  if (shown.status === "rejected") throw shown.reason;
};

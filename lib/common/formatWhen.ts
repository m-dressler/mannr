/**
 * The calendar day `date` falls on in `timeZone`, as a day count since the
 * epoch, so two of them subtract to whole days whatever DST does between.
 */
const dayNumber = (date: Date, timeZone: string | undefined): number => {
  const [year, month, day] = date
    .toLocaleDateString("en-CA", { timeZone }) // YYYY-MM-DD
    .split("-")
    .map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
};

/**
 * When something happened, as people say it, relative to `now`: "Today
 * 09:14 AM", "Yesterday 10:02 PM", "Oct 7, 10:02 PM" this year, and with
 * the year before that. Days are calendar days in `timeZone`; `locale` and
 * `timeZone` default to the viewer's.
 */
export const formatWhen = (
  at: Date,
  now: Date,
  { locale, timeZone }: { locale?: string; timeZone?: string } = {},
): string => {
  const time = { hour: "2-digit", minute: "2-digit", timeZone } as const;
  const daysAgo = dayNumber(now, timeZone) - dayNumber(at, timeZone);

  if (daysAgo === 0 || daysAgo === 1) {
    const day = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
      .format(-daysAgo, "day");
    const capitalized = day.charAt(0).toLocaleUpperCase(locale) +
      day.slice(1);
    return `${capitalized} ${at.toLocaleTimeString(locale, time)}`;
  }

  const sameYear = at.toLocaleDateString("en-CA", { timeZone }).slice(0, 4) ===
    now.toLocaleDateString("en-CA", { timeZone }).slice(0, 4);
  return at.toLocaleString(locale, {
    ...time,
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
};

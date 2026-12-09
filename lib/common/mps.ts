/**
 * How the bank writes amounts of Masculinity Points. On screen the currency
 * is its sign, <abbr class="mps" title="Masculinity Points">MP</abbr> (see
 * `.mps` in style.css); where only text goes, such as push notifications,
 * it's the abbreviation "MP". Either way it goes before the number, as "€"
 * does, and a sign goes before both: "+MP 50".
 */

/**
 * A signed amount split for display: the sign that goes before the currency,
 * and the absolute amount grouped for `locale` (the viewer's by default).
 */
export const toAmountParts = (
  delta: number,
  locale?: string,
): { sign: "+" | "-" | ""; amount: string } => ({
  sign: delta > 0 ? "+" : delta < 0 ? "-" : "",
  amount: new Intl.NumberFormat(locale).format(Math.abs(delta)),
});

/**
 * An amount where the sign can't render: "MP 10,996", or "+MP 50" when
 * `signed`. Unsigned, it's the sum moved, so a negative amount drops its
 * minus and leaves the direction to the words around it.
 */
export const formatMpText = (
  amount: number,
  { signed = false, locale }: { signed?: boolean; locale?: string } = {},
): string => {
  const parts = toAmountParts(amount, locale);
  return `${signed ? parts.sign : ""}MP ${parts.amount}`;
};

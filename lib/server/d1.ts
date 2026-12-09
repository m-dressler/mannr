/**
 * Whether the write behind `result` changed exactly one row. The write must
 * end in `RETURNING` (e.g. `RETURNING id`), so its result lists the rows it
 * changed, and nothing else.
 *
 * D1's `meta.changes` can't tell: it counts the rows triggers wrote too, and
 * the versioning triggers (see `lib/d1/versioning.sql`) write several per
 * row. SQL's `changes()` is unaffected, so `WHERE changes() = 1` chains
 * inside a batch still hold.
 */
export const wroteOneRow = (result: { results: unknown[] }): boolean =>
  result.results.length === 1;

/**
 * `value` written as a SQL integer literal, for statements that can't take
 * it as a bound parameter: the local dev server's D1 `batch()` (cf-page
 * 0.8.9) drops parameters, while production's doesn't. Only a safe
 * non-negative integer is written, so the literal can never be anything but
 * a number; anything else throws a `RangeError`.
 */
export const sqlInteger = (value: number): string => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Not a safe non-negative integer: ${value}`);
  }
  return String(value);
};

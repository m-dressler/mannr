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

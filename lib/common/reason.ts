import BANK_METADATA from "@src/bank/meta.json" with { type: "json" };

/**
 * A transaction's `reason` as people read it. Standard reasons are stored
 * as `id:<n>`, keys of `standardTransactions` in the bank's meta.json, and
 * read as their name; custom reasons read as written. An id meta.json no
 * longer knows reads as stored rather than vanishing.
 */
export const reasonText = (reason: string): string => {
  if (!reason.startsWith("id:")) return reason;
  const id = reason.substring(3);
  const [name] = Object.entries(BANK_METADATA.standardTransactions)
    .find(([key]) => key === id)?.[1] ?? [];
  return typeof name === "string" ? name : reason;
};

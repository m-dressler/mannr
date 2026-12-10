/**
 * The login page drops any copy of the bank left on this device: whoever
 * logs in next must never find the last viewer's private data.
 *
 * @module
 */
import { BANK_STORE_KEY, RETIRED_STORE_KEYS } from "@lib/common/bankStore.ts";

[BANK_STORE_KEY, ...RETIRED_STORE_KEYS].forEach((key) =>
  localStorage.removeItem(key)
);

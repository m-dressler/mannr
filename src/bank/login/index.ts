/**
 * The login page sends someone already logged in on to the bank, as its
 * viewer hint tells (a dead session's first sync answers 401, which clears
 * the hint and sends them back here). For anyone else it drops any copy of
 * the bank left on this device: whoever logs in next must never find the
 * last viewer's private data.
 *
 * @module
 */
import { BANK_STORE_KEY, RETIRED_STORE_KEYS } from "@lib/common/bankStore.ts";
import { readViewerKey } from "@lib/common/viewerCookie.ts";

if (readViewerKey(document.cookie) !== null) location.replace("/bank");
else {
  [BANK_STORE_KEY, ...RETIRED_STORE_KEYS].forEach((key) =>
    localStorage.removeItem(key)
  );
}

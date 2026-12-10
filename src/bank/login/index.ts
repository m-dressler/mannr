/**
 * The login page sends someone logged in on to the bank: whoever this
 * device holds their own synced copy for, as the viewer hint names them.
 * The hint alone isn't enough, as it can outlive the session (a session
 * cookie gone missing) or name a banned viewer: their sync answers 401 or
 * 403, which drops the copy and sends the page here, and the bank would
 * only send them back. For anyone else it drops any copy of the bank left
 * on this device: whoever logs in next must never find the last viewer's
 * private data.
 *
 * Shown again from the back/forward cache, it checks again: someone may
 * have logged in in another tab meanwhile.
 *
 * @module
 */
import {
  BANK_STORE_KEY,
  decideStore,
  parseStore,
  RETIRED_STORE_KEYS,
} from "@lib/common/bankStore.ts";
import { readViewerKey } from "@lib/common/viewerCookie.ts";

/** Sends the visitor on to the bank if logged in here, else drops any copy */
const routeVisitor = () => {
  const decision = decideStore(
    readViewerKey(document.cookie),
    parseStore(localStorage.getItem(BANK_STORE_KEY)),
  );
  if (decision.action === "use" && decision.store) {
    location.replace("/bank");
    return;
  }
  [BANK_STORE_KEY, ...RETIRED_STORE_KEYS].forEach((key) =>
    localStorage.removeItem(key)
  );
};

routeVisitor();
addEventListener("pageshow", (event) => {
  if ((event as PageTransitionEvent).persisted) routeVisitor();
});

/**
 * The about page's script: it renders nothing from the bank, but keeps the
 * app's service worker installed and current like every bank page, and
 * shows when the device is offline. It doesn't use the store: the page is
 * open to anyone, logged in or not.
 *
 * @module
 */
import { confirmReconnects } from "@lib/client/offline.ts";
import "@lib/client/serviceWorker.ts";

confirmReconnects();

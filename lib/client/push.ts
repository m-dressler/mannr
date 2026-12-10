import { registerServiceWorker } from "@lib/client/serviceWorker.ts";
import { SERVICE_WORKER } from "@lib/common/precache.ts";
import { withTimeout } from "@lib/common/timeout.ts";
import { decodeBase64Url } from "@std/encoding/base64url";
import type { PushStatus } from "@src/bank/api/push/+fn.ts";

/**
 * How long enabling pushes waits for the service worker to become active,
 * in ms, before failing: a first install precaches the whole app first
 */
const WORKER_READY_TIMEOUT_MS = 15_000;

/**
 * Whether this device gets pushes: `unsupported` where the browser can't
 * (on iOS: anywhere but the Home Screen app), `denied` once the user blocked
 * notifications, else `on` or `off` as the server knows it, or `unknown`
 * while the server is out of reach to say.
 */
export type PushState = "unsupported" | "denied" | "off" | "on" | "unknown";

/**
 * This device's {@link PushState}, and the endpoint of its browser
 * subscription if it has one, which logging out sends along to stop it.
 */
export type PushDevice = { state: PushState; endpoint: string | null };

const isSupported = (): boolean =>
  "serviceWorker" in navigator && "PushManager" in window &&
  "Notification" in window;

/**
 * Headers for the push route. Asking for JSON makes failures answer with
 * their error status rather than a redirect, which `fetch` would follow to
 * a page that loads fine and so passes as success.
 */
const JSON_HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
} as const;

const currentSubscription = async (): Promise<PushSubscription | null> => {
  const registration = await navigator.serviceWorker.getRegistration(
    SERVICE_WORKER.scope,
  );
  return (await registration?.pushManager.getSubscription()) ?? null;
};

/**
 * The server's push status, for `endpoint` if given; `null` if no answer
 * came (offline). Rejects on an error answer.
 */
const fetchStatus = async (endpoint?: string): Promise<PushStatus | null> => {
  const query = endpoint ? `?${new URLSearchParams({ endpoint })}` : "";
  const response = await fetch(`/bank/api/push${query}`, {
    headers: { Accept: JSON_HEADERS.Accept },
  }).catch(() => null);
  if (response === null) return null;
  if (!response.ok) {
    throw new Error("Couldn't get push status", { cause: response });
  }
  return response.json<PushStatus>();
};

/** The server's key to push with; rejects if it can't be had */
const publicKey = async (): Promise<string> => {
  const status = await fetchStatus();
  if (status === null) throw new Error("Couldn't reach the server");
  return status.publicKey;
};

/** This device's {@link PushDevice} */
export const getPushDevice = async (): Promise<PushDevice> => {
  if (!isSupported()) return { state: "unsupported", endpoint: null };
  if (Notification.permission === "denied") {
    return { state: "denied", endpoint: null };
  }

  const subscription = await currentSubscription();
  if (!subscription) return { state: "off", endpoint: null };
  // A subscription the server forgot (e.g. after logging out) pushes nothing
  const status = Notification.permission === "granted"
    ? await fetchStatus(subscription.endpoint)
    : { subscribed: false };
  // Offline: the endpoint is still known, which logging out sends along
  if (status === null) {
    return { state: "unknown", endpoint: subscription.endpoint };
  }
  return {
    state: status.subscribed ? "on" : "off",
    endpoint: subscription.endpoint,
  };
};

/**
 * Asks for permission, subscribes this device and has the server push to it.
 * Call it straight from a tap: browsers, iOS above all, only prompt for
 * permission in response to one.
 */
export const enablePush = async (): Promise<PushDevice> => {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return {
      state: permission === "denied" ? "denied" : "off",
      endpoint: null,
    };
  }

  await registerServiceWorker();
  // Subscribing needs an active worker; `register` may still be installing,
  // and if installing fails (it can't precache), `ready` never settles
  const registration = await withTimeout(
    navigator.serviceWorker.ready,
    WORKER_READY_TIMEOUT_MS,
    "The service worker didn't become active",
  );
  const subscription = await registration.pushManager.getSubscription() ??
    await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeBase64Url(await publicKey()),
    });

  const response = await fetch("/bank/api/push", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(subscription),
  });
  if (!response.ok) {
    throw new Error("Couldn't subscribe to pushes", { cause: response });
  }
  return { state: "on", endpoint: subscription.endpoint };
};

/** Has the server stop pushing to this device, and unsubscribes it */
export const disablePush = async (): Promise<PushDevice> => {
  const subscription = await currentSubscription();
  if (subscription) {
    const response = await fetch("/bank/api/push", {
      method: "DELETE",
      headers: JSON_HEADERS,
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    if (!response.ok) {
      throw new Error("Couldn't unsubscribe from pushes", { cause: response });
    }
    await subscription.unsubscribe();
  }
  return { state: "off", endpoint: null };
};

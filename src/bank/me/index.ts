import "@lib/client/offline.ts";
import { subscribe } from "@lib/client/bankStore.ts";
import {
  disablePush,
  enablePush,
  getPushDevice,
  type PushDevice,
  type PushState,
} from "@lib/client/push.ts";
import { replaceProfilePicture } from "@lib/client/replaceProfilePicture.ts";
import { BANK_STORE_KEY } from "@lib/common/bankStore.ts";
import { toAmountParts } from "@lib/common/mps.ts";
import {
  CONNECTIVITY_EVENT,
  type ConnectivityDetail,
} from "@lib/common/offline.ts";
import { hasRole, ROLES } from "@lib/common/roles.ts";
import onDomReady from "@md/on-dom-ready";

replaceProfilePicture();

/** A balance's number; the MP sign before it is in the markup */
const formatMps = (n: number) => toAmountParts(n).amount;

const formatJoined = (epochMillisOrSeconds: number) => {
  if (!epochMillisOrSeconds) return "–";
  // Older seed rows use ms, the schema default uses seconds — disambiguate
  // by magnitude rather than guessing.
  const ms = epochMillisOrSeconds > 1e12
    ? epochMillisOrSeconds
    : epochMillisOrSeconds * 1000;
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

/** The push state last shown; `unknown` is read again once back online */
let pushState: PushState | "failed" | null = null;

/**
 * Shows the notification texts and buttons for `state`: those whose
 * space-separated `data-push-state` names it.
 */
const showPushState = (state: PushState | "failed") => {
  pushState = state;
  document.querySelectorAll<HTMLElement>("[data-push-state]").forEach((el) => {
    el.hidden = !el.dataset.pushState?.split(" ").includes(state);
  });
};

/**
 * Shows `device`'s state and hands its endpoint to the logout form, which
 * stops pushes to this device on the way out. An `unknown` state shows no
 * text or toggle of its own: offline, the page's offline hint says why.
 */
const showPushDevice = ({ state, endpoint }: PushDevice) => {
  showPushState(state);
  const input = document.querySelector<HTMLInputElement>(
    'input[name="push_endpoint"]',
  );
  if (input) input.value = endpoint ?? "";
};

/**
 * Runs a push toggle with its button disabled and `aria-busy` (which keeps
 * the page from reloading onto a new build meanwhile), showing how it went
 */
const togglePush = (
  button: HTMLButtonElement,
  toggle: () => Promise<PushDevice>,
) => {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  toggle()
    .then(showPushDevice)
    .catch((error) => {
      console.error("Couldn't toggle push notifications", error);
      showPushState("failed");
    })
    .finally(() => {
      button.disabled = false;
      button.removeAttribute("aria-busy");
    });
};

onDomReady(() => {
  // The viewer's private copy of the bank mustn't outlive their session here
  document.querySelector('form[action="/bank/logout"]')
    ?.addEventListener("submit", () => localStorage.removeItem(BANK_STORE_KEY));

  /** Reads and shows this device's push state */
  const readPushDevice = () =>
    getPushDevice().then(showPushDevice).catch((error) => {
      console.error("Couldn't read push state", error);
      showPushState("failed");
    });
  readPushDevice();
  // Read offline, the state is asked for again once the server answers
  addEventListener(CONNECTIVITY_EVENT, (event) => {
    const { reach } = (event as CustomEvent<ConnectivityDetail>).detail;
    if (reach === "answered" && pushState === "unknown") readPushDevice();
  });

  const enable = document.getElementById("push-enable");
  const disable = document.getElementById("push-disable");
  if (enable instanceof HTMLButtonElement) {
    enable.addEventListener("click", () => togglePush(enable, enablePush));
  }
  if (disable instanceof HTMLButtonElement) {
    disable.addEventListener("click", () => togglePush(disable, disablePush));
  }
});

onDomReady(() =>
  subscribe(({ viewer: userInfo }) => {
    const setText = (id: string, value: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    };
    const toggleGroup = (attr: string, show: boolean) => {
      document.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
        el.hidden = !show;
      });
    };

    const fullName = [userInfo.first_name, userInfo.last_name]
      .filter(Boolean)
      .join(" ")
      .trim();
    setText("display-name", fullName || userInfo.email);
    setText("email-line", userInfo.email);

    const available = Math.max(userInfo.mps - userInfo.reserved_mps, 0);
    setText("stat-mps", formatMps(userInfo.mps));
    setText("stat-reserved", formatMps(userInfo.reserved_mps));
    setText("stat-available", formatMps(available));
    toggleGroup("data-show-if-reserved", userInfo.reserved_mps > 0);

    setText(
      "stat-streak",
      `${userInfo.streak_days} ${
        userInfo.streak_days === 1 ? "day" : "days"
      } 🔥`,
    );

    setText("stat-joined", formatJoined(userInfo.created_at));

    setText("stat-referrer", userInfo.referrer_name ?? "");
    toggleGroup("data-show-if-referrer", !!userInfo.referrer_name);

    setText("stat-invited", `${userInfo.invited_count}`);
    toggleGroup("data-show-if-invited", userInfo.invited_count > 0);

    // The roles list starts collapsed, so its summary says how many are held
    const roles = Object.values(ROLES);
    const held = roles.filter((role) => hasRole(userInfo.roles, role)).length;
    setText("roles-count", `· ${held} of ${roles.length}`);

    for (const role of roles) {
      const row = document.getElementById(`role-row-${role}`);
      if (!row) continue;
      const has = hasRole(userInfo.roles, role);
      row.classList.toggle("opacity-40", !has);
      const indicator = row.querySelector<HTMLElement>("[data-role-indicator]");
      if (indicator) indicator.textContent = has ? "●" : "○";
    }

    const inviteLink = document.getElementById("invite-link");
    if (inviteLink) inviteLink.hidden = !hasRole(userInfo.roles, "invite_user");
  })
);

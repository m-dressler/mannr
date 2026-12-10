import "@lib/client/offline.ts";
import { firstSync, subscribe, sync, update } from "@lib/client/bankStore.ts";
import { renderStreakFlame } from "@lib/client/renderStreakFlame.ts";
import { replaceProfilePicture } from "@lib/client/replaceProfilePicture.ts";
import {
  applyCreated,
  applyTransactionChange,
  askCandidates,
  type BankStore,
  type CardStatus,
  type HistoryCard,
  toHistoryCard,
  userHistory,
} from "@lib/common/bankStore.ts";
import { countUpValue } from "@lib/common/countUp.ts";
import { formatWhen } from "@lib/common/formatWhen.ts";
import { toGravatarUrl } from "@lib/common/gravatar.ts";
import { withViewTransition } from "@lib/client/viewTransition.ts";
import { toAmountParts } from "@lib/common/mps.ts";
import { reasonText } from "@lib/common/reason.ts";
import { hasRole } from "@lib/common/roles.ts";
import { parseTransactionDirection } from "@lib/common/transactionDirection.ts";
import {
  HTMLTemplater,
  type TemplateAttributeMapper,
  type TemplateElementMapper,
} from "@md/html-templater";
import onDomReady from "@md/on-dom-ready";
import fuzzysort from "fuzzysort";
import type { TransactionChange } from "@lib/server/transaction/view.ts";
import BANK_METADATA_RAW from "../meta.json" with { type: "json" };
import type { CreatedTransaction } from "../api/users/[userId]/transactions/+fn.ts";
import { type AskPlan, MAX_ASKED } from "@lib/server/transaction/ask.ts";

/** Adds standard transactions from {@link BANK_METADATA_RAW} to select elements and handles mode toggle */
onDomReady(() => {
  const { standardTransactions } = BANK_METADATA_RAW as unknown as BankMetadata;

  /** List of transactions sorted by absolute value */
  const transactionList = Object.entries(standardTransactions).map((
    [id, [name, delta]],
  ) => ({ id, name, delta }));
  // Sort by absolute delta value
  transactionList.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta));

  const transactionToTemplateMapper = (
    { id, name, delta }: typeof transactionList[number],
  ): TemplateElementMapper => ({
    input: { value: `id:${id}` },
    "[data-type=name]": { textContent: name },
    // Only losses carry a sign here; the send list would be all pluses
    "[data-type=sign]": { textContent: delta < 0 ? "-" : "" },
    "[data-type=amount]": { textContent: toAmountParts(delta).amount },
  });

  new HTMLTemplater("#send-mps-option-container template").instantiate(
    transactionList.filter((v) => v.delta > 0).map(transactionToTemplateMapper),
  );

  new HTMLTemplater("#revoke-mps-option-container template").instantiate(
    transactionList.filter((v) => v.delta < 0).map(transactionToTemplateMapper),
  );

  for (const id of ["send-mps-modal", "revoke-mps-modal"]) {
    const modal = document.getElementById(id)!;
    const searchInput = modal.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    const olElement = modal.querySelector<HTMLOListElement>("ol")!;
    const lis = Array.from(olElement.querySelectorAll("li"));

    // Handle search
    searchInput.addEventListener("input", () => {
      const search = searchInput.value;
      const sorted = fuzzysort.go(search, lis, {
        key: "textContent",
        all: true,
      });
      // Remove all
      for (const li of lis) li.remove();
      // Insert in order
      for (const { obj } of sorted) olElement.appendChild(obj);
    });

    // Handle custom/standard transaction
    const customInputs = modal.querySelectorAll<HTMLInputElement>(
      'input[type=text][name="reason"],[name="delta"]',
    );
    // Clear custom values on standard select
    olElement.addEventListener(
      "input",
      () => customInputs.forEach((e) => e.value = ""),
    );
    // Clear standard select on custom values
    customInputs.forEach((e) =>
      e.addEventListener("input", () => {
        const checked = olElement.querySelector<HTMLInputElement>(
          "input:checked",
        );
        if (checked) checked.checked = false;
      })
    );
  }

  /**
   * Transaction history tab being viewed: from `?direction=` on load, then
   * from the tab last clicked
   */
  let direction = parseTransactionDirection(
    new URLSearchParams(location.search).get("direction"),
  );
  const directionTabs = document.querySelectorAll<HTMLAnchorElement>(
    "a[data-direction]",
  );
  /** Marks the tab for {@link direction} as the current one */
  const markDirectionTab = () =>
    directionTabs.forEach((tab) =>
      tab.dataset.direction === direction
        ? tab.setAttribute("aria-current", "page")
        : tab.removeAttribute("aria-current")
    );
  markDirectionTab();

  const getElByDatatype = <E extends Element = Element>(dataType: string) =>
    document.querySelector<E>(`[data-type=${dataType}]`);

  const createBtn = getElByDatatype<HTMLButtonElement>("create-btn")!;
  const transferBtn = getElByDatatype<HTMLButtonElement>("transfer-btn")!;
  const modeInput = getElByDatatype<HTMLInputElement>("mode-input")!;

  /**
   * The user whose page this is, from the URL path
   * (`/bank/users/<id>`, the trailing slash optional); `NaN` if it names none
   */
  const profileUserId = Number(
    location.pathname.match(/^\/bank\/users\/(\d+)\/?$/)?.[1],
  );
  const userApi = `/bank/api/users/${profileUserId}`;

  // Set mode when buttons are clicked
  // Switching mode makes it a new transaction, like editing a field does
  const setMode = (mode: "create" | "transfer") => {
    if (modeInput.value === mode) return;
    modeInput.value = mode;
    if (modeInput.form) renewClientKey(modeInput.form);
  };
  createBtn.addEventListener("click", () => setMode("create"));
  transferBtn.addEventListener("click", () => setMode("transfer"));

  /**
   * Gives `form` a fresh idempotency key, making its next submit a new
   * transaction rather than a retry of the last one
   */
  const renewClientKey = (form: HTMLFormElement) => {
    const input = form.querySelector<HTMLInputElement>(
      "input[name=client_key]",
    );
    if (input) input.value = crypto.randomUUID();
  };

  // A created transaction shows at once, with the balances it moved; the
  // sync then brings whatever else changed
  const handleFormResponse = (e: Event) => {
    if (!(e instanceof CustomEvent)) return;
    const { success, data } = e.detail as {
      success: boolean;
      data: CreatedTransaction | null;
    };
    if (!success || !data) return;
    const form = e.target as HTMLFormElement;
    form.reset();
    renewClientKey(form);
    form.closest("dialog")?.close();
    update((store) => applyCreated(store, data));
    sync();
  };

  document.querySelectorAll<HTMLFormElement>(
    "#send-mps-form, #revoke-mps-form",
  ).forEach((form) => {
    form.action = `${userApi}/transactions`;
    form.addEventListener("form-response", handleFormResponse);
    renewClientKey(form);
    // Changing what is submitted makes it a new transaction; resubmitting it
    // unchanged (e.g. after a lost response) retries the last one. Only
    // named fields count: searching the list submits nothing
    const onEdit = (e: Event) => {
      if ((e.target as HTMLInputElement).name) renewClientKey(form);
    };
    form.addEventListener("input", onEdit);
    form.addEventListener("change", onEdit);
  });

  // ###########################################
  // # Transaction history, from the bank copy #
  // ###########################################

  const container = document.getElementById("transactions-list")!;
  /** Shown instead of the history when the tab holds no transactions */
  const emptyHistory = document.getElementById("transactions-empty")!;
  const transactionTemplater = new HTMLTemplater("#transaction-template");

  /**
   * The revocable card tapped open to offer revoking, if any. Kept by id: a
   * render makes every card anew
   */
  let expandedId: number | null = null;

  /** A card's template mapping by slot name (`data-slot`), not selector */
  type SlotMapper = Record<string, TemplateAttributeMapper<HTMLElement>>;

  /** The slot mapping of a card's status, by {@link CardStatus} */
  const toStatusTemplate = (status: CardStatus): SlotMapper => {
    if (status.kind === "active") return { status: null, "btn-vouch": null };
    if (status.kind === "revoked") {
      return {
        status: { classList: ["badge-revoked"] },
        "status-revoked": { className: "" },
        "btn-vouch": null,
      };
    }
    const vouches = `(${status.vouches}/${status.required})`;
    // A vouch the viewer may give is the status itself, made a button
    if (status.kind === "vouchable") return { status: null, vouches };
    return {
      status: { classList: [`badge-${status.kind}`] },
      [`status-${status.kind}`]: { className: "" },
      vouches,
      "btn-vouch": null,
    };
  };

  /** The template mapping that renders `card` */
  const toCardTemplate = (
    { transaction, direction, counterparty, status, canRevoke, canAsk }:
      HistoryCard,
  ): TemplateElementMapper => {
    const toSlots = (map: SlotMapper): TemplateElementMapper =>
      Object.fromEntries(
        Object.entries(map).map(([k, v]) => [`[data-slot="${k}"]`, v]),
      );
    const id = String(transaction.id);
    const revoked = status.kind === "revoked";
    /** Whether the card opens on a tap, to offer what's rarely needed */
    const expandable = canRevoke || canAsk;
    const expanded = expandable && expandedId === transaction.id;

    return toSlots({
      // Each card glides to its new place when the history re-renders, and
      // grows in place when tapped open
      card: {
        style: { viewTransitionName: `transaction-${transaction.id}` },
        // Out of the running, a revoked card steps back
        classList: revoked ? ["opacity-60"] : [],
        ...(expandable && {
          "data-id": id,
          tabIndex: 0,
          role: "button",
          "aria-expanded": String(expanded),
          classList: ["cursor-pointer"],
        }),
      },
      date: {
        textContent: formatWhen(
          new Date(transaction.created_at * 1000),
          new Date(),
        ),
      },
      reason: reasonText(transaction.reason),
      [direction]: { className: "" },
      creator: counterparty,
      delta: {
        classList: [
          `text-${transaction.delta >= 0 ? "green" : "red"}-500`,
          ...(revoked ? ["line-through"] : []),
        ],
      },
      "delta-sign": toAmountParts(transaction.delta).sign,
      "delta-amount": toAmountParts(transaction.delta).amount,
      "btn-vouch": { "data-id": id },
      ...toStatusTemplate(status),
      // Asking for vouches and revoking are rare: offered only on the card
      // tapped open
      ...(expanded
        ? {
          "btn-ask": canAsk ? { "data-id": id } : null,
          "btn-revoke": canRevoke ? { "data-id": id } : null,
        }
        : { actions: null }),
    });
  };

  /** Shows the toast named `name` (src/js/toast.ts) */
  const toast = (name: string) =>
    dispatchEvent(new CustomEvent("toast", { detail: name }));

  /** Handle vouch button click */
  const handleVouch = async (transactionId: number): Promise<void> => {
    try {
      const response = await fetch(
        `/bank/api/transactions/${transactionId}/vouch`,
        { method: "POST" },
      );

      if (response.ok) {
        const change = await response.json<TransactionChange>();
        update((store) =>
          applyTransactionChange(store, change, { vouched: true })
        );
        sync();
      } else {
        console.error(await response.json<{ message?: string }>());
        toast("vouch_failed");
      }
    } catch (error) {
      console.error("Vouch error:", error);
      toast("vouch_failed");
    }
  };

  /**
   * The sheet asking for a revocation's optional reason. A card's revoke
   * button opens it (src/js/dialog.ts) after pointing its form at the card's
   * transaction; the form posts itself (src/js/form.ts)
   */
  const revokeDialog = document.querySelector<HTMLDialogElement>(
    "#revoke-transaction-modal",
  )!;
  const revokeForm = document.querySelector<HTMLFormElement>(
    "#revoke-transaction-form",
  )!;

  /** Readies the revoke sheet for transaction `transactionId` */
  const prepareRevoke = (transactionId: number) => {
    revokeForm.reset();
    revokeForm.action = `/bank/api/transactions/${transactionId}/revoke`;
  };

  revokeForm.addEventListener("form-response", (e) => {
    if (!(e instanceof CustomEvent)) return;
    const { success, data } = e.detail as {
      success: boolean;
      data: TransactionChange | { message?: string } | null;
    };
    if (success && data && "transaction" in data) {
      revokeDialog.close();
      update((store) =>
        applyTransactionChange(store, data, { vouched: false })
      );
      sync();
    } else if (data) {
      // An answer without one means the request failed: form.ts toasted
      console.error(data);
      toast("revoke_failed");
    }
  });

  /**
   * The transactions a card button's request is under way for. Kept by id,
   * not on the button: a sync meanwhile renders the cards anew, with fresh
   * buttons for the same transaction
   */
  const busyIds = new Set<number>();

  /**
   * Runs `write`, a card button's request on transaction `id`, unless one
   * is under way for it already: a second click, on the same button or on
   * one rendered since, sends nothing. Meanwhile `button` is disabled and
   * the history marked `aria-busy`, so the page waits with reloading onto
   * a new build.
   */
  const whileBusy = async (
    id: number,
    button: HTMLButtonElement,
    write: () => Promise<void>,
  ) => {
    if (busyIds.has(id)) return;
    busyIds.add(id);
    button.disabled = true;
    container.setAttribute("aria-busy", "true");
    try {
      await write();
    } finally {
      busyIds.delete(id);
      button.disabled = false;
      if (busyIds.size === 0) container.removeAttribute("aria-busy");
    }
  };

  // Event delegation for vouch/revoke buttons
  /** Opens the revocable card `card` to offer revoking, or closes it */
  const toggleCard = (card: HTMLElement) => {
    const id = Number(card.dataset.id);
    expandedId = expandedId === id ? null : id;
    withViewTransition(() => latest && render(latest));
  };

  container.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (
      !(e.target instanceof HTMLElement) || !e.target.matches("li[data-id]")
    ) {
      return;
    }
    e.preventDefault();
    toggleCard(e.target);
  });

  container.addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    const target = e.target.closest("button");
    if (!target) {
      const card = e.target.closest<HTMLElement>("li[data-id]");
      if (card) toggleCard(card);
      return;
    }

    const buttonType = target.getAttribute("data-slot");
    if (buttonType === "btn-vouch") {
      const id = parseInt(target.getAttribute("data-id") || "0", 10);
      if (id) whileBusy(id, target, () => handleVouch(id));
    } else if (buttonType === "btn-revoke") {
      // Opening the sheet is src/js/dialog.ts's, further up the tree
      const id = parseInt(target.getAttribute("data-id") || "0", 10);
      if (id) prepareRevoke(id);
    } else if (buttonType === "btn-ask") {
      const id = parseInt(target.getAttribute("data-id") || "0", 10);
      if (id) prepareAsk(id);
    }
  });

  // ######################
  // # Asking for vouches #
  // ######################

  const askDialog = document.querySelector<HTMLDialogElement>(
    "#ask-vouches-modal",
  )!;
  const askForm = document.querySelector<HTMLFormElement>(
    "#ask-vouches-form",
  )!;
  const askSearch = document.querySelector<HTMLInputElement>("#ask-search")!;
  const askTemplater = new HTMLTemplater("#ask-candidates template");
  /** Elements of the ask sheet, by their `data-type` */
  const inAsk = <E extends HTMLElement = HTMLElement>(type: string) =>
    askDialog.querySelector<E>(`[data-type=${type}]`)!;
  const askSubmit = inAsk<HTMLButtonElement>("ask-submit");
  /**
   * The lines of the report after asking, with `[NAMES]` where the names go
   * (see {@link showAskReport})
   */
  const reportLines = (["asked", "unreachable", "skipped"] as const).map(
    (key) => {
      const el = inAsk(`report-${key}`);
      return { key, el, text: el.textContent?.trim() ?? "" };
    },
  );

  /** Shows the sheet choosing whom to ask, or the report after asking */
  const showAskStep = (step: "choose" | "report") => {
    inAsk("ask-choose").hidden = step !== "choose";
    inAsk("ask-report").hidden = step !== "report";
    askSubmit.hidden = step !== "choose";
    inAsk("close-cancel").hidden = step !== "choose";
    inAsk("close-done").hidden = step !== "report";
  };

  /**
   * Shows how many are picked on the Ask button, which needs one at least;
   * once {@link MAX_ASKED} are, nobody more may be
   */
  const countPicked = () => {
    const boxes = askForm.querySelectorAll<HTMLInputElement>(
      "input[name=user]:not([data-vouched])",
    );
    const picked = [...boxes].filter((box) => box.checked).length;
    boxes.forEach((box) => box.disabled = !box.checked && picked >= MAX_ASKED);
    inAsk("ask-count").textContent = picked > 0 ? `(${picked})` : "";
    askSubmit.disabled = picked === 0;
  };

  /**
   * Readies the ask sheet for transaction `transactionId`: everyone who may
   * vouch for it, those who already did last and not to be picked
   */
  const prepareAsk = (transactionId: number) => {
    const transaction = latest?.transactions[transactionId];
    if (!latest || !transaction) return;
    askForm.reset();
    askForm.action = `/bank/api/transactions/${transactionId}/ask`;
    askTemplater.clear();
    const candidates = askCandidates(
      latest,
      transaction,
      latest.viewer.userId,
    );
    // Instantiating nothing would render one blank row
    if (candidates.length > 0) {
      askTemplater.instantiate(candidates.map(({ user, vouched }) => ({
        li: { "data-name": `${user.first_name} ${user.last_name}` },
        "[data-type=name]": { textContent: user.first_name },
        input: {
          value: String(user.id),
          disabled: vouched,
          // Never to be picked, whatever the count
          ...(vouched && { "data-vouched": "" }),
        },
        ...(!vouched && { "[data-type=vouched]": null }),
      })));
    }
    inAsk("ask-none").hidden = candidates.length > 0;
    showAskStep("choose");
    countPicked();
  };

  askForm.addEventListener("change", countPicked);

  // Searching hides who doesn't match, keeping whom one picked
  askSearch.addEventListener("input", () => {
    const query = askSearch.value.trim().toLowerCase();
    askDialog.querySelectorAll<HTMLElement>("#ask-candidates li")
      .forEach((li) =>
        li.hidden = !(li.dataset.name ?? "").toLowerCase().includes(query)
      );
  });

  /**
   * Says whom asking reached: each line names its people, or goes unshown
   * without any
   */
  const showAskReport = (
    { asked, withoutNotifications, skipped }: AskPlan,
  ) => {
    const names = new Intl.ListFormat(undefined, { type: "conjunction" });
    const nameOf = (id: number) => latest?.users[id]?.first_name ?? "Someone";
    const ids = {
      asked,
      unreachable: withoutNotifications,
      skipped,
    };
    for (const { key, el, text } of reportLines) {
      el.hidden = ids[key].length === 0;
      el.textContent = text.replace(
        "[NAMES]",
        names.format(ids[key].map(nameOf)),
      );
    }
    showAskStep("report");
  };

  // Everyone reached closes the sheet; anyone to tell in person, or no
  // longer to be asked, is reported in it
  askForm.addEventListener("form-response", (e) => {
    if (!(e instanceof CustomEvent)) return;
    const { success, data } = e.detail as {
      success: boolean;
      data: AskPlan | { message?: string } | null;
    };
    if (success && data && "asked" in data) {
      if (data.withoutNotifications.length + data.skipped.length === 0) {
        askDialog.close();
        toast("vouches_asked");
      } else showAskReport(data);
    } else if (data) {
      // The answer's toast says why (form.ts shows it); asking again can't
      // help, and the card may have moved on: the sync shows how
      console.error(data);
      askDialog.close();
      sync();
    }
  });

  // ##############################
  // # Ban / unban control toggle #
  // ##############################

  /** The quiet icon opening the ban confirmation, whose form bans */
  const banButton = document.querySelector<HTMLButtonElement>(
    "[data-role=ban-btn]",
  );
  const banForm = document.querySelector<HTMLFormElement>(
    "[data-role=ban-form]",
  );
  const unbanForm = document.querySelector<HTMLFormElement>(
    "[data-role=unban-form]",
  );
  const banner = document.getElementById("banned-banner");
  if (banForm) banForm.action = `${userApi}/ban`;
  if (unbanForm) unbanForm.action = `${userApi}/unban`;
  // The form's own toast says it worked, the confirmation closes, and the
  // sync shows the new state
  const onBanResponse = (e: Event) => {
    if (!(e instanceof CustomEvent && e.detail?.success)) return;
    (e.target as HTMLFormElement).closest("dialog")?.close();
    sync();
  };
  banForm?.addEventListener("form-response", onBanResponse);
  unbanForm?.addEventListener("form-response", onBanResponse);

  /** The icons opening the send and revoke dialogs: no use on a banned owner */
  const mpsActions = document.getElementById("mps-actions");

  /** Shows whether `owner`, the profile owner, is banned, and the viewer's controls */
  const showBanControls = (store: BankStore, owner: UiUser) => {
    const targetIsBanned = owner.banned;
    // The API refuses transactions on a banned user anyway
    if (mpsActions) mpsActions.hidden = targetIsBanned;
    const viewerCanBan = hasRole(store.viewer.roles, "ban_users") &&
      profileUserId !== store.viewer.userId;

    // Non-admins still see the banner so the profile is honest about it
    if (banner) banner.hidden = !targetIsBanned;
    if (banButton) banButton.hidden = !viewerCanBan || targetIsBanned;
    if (unbanForm) unbanForm.hidden = !viewerCanBan || !targetIsBanned;
  };

  const profile = document.getElementById("profile")!;
  const notFound = document.getElementById("user-not-found")!;
  const avatar = document.querySelector<HTMLImageElement>("#profile-picture")!;
  const nameEl = document.getElementById("name")!;
  const balanceEl = document.getElementById("mps-balance")!;
  const mpsAmountEl = balanceEl.querySelector<HTMLElement>("[data-mps]")!;
  /**
   * The dialog headings naming the owner, with `[NAME]` where the name goes
   * and `[MP]` where the currency sign does
   */
  const ownerNamed = Array.from(
    document.querySelectorAll<HTMLElement>("[data-type=owner-named]"),
    (el) => ({ el, text: el.textContent ?? "" }),
  );
  /** The MP sign as the page renders it (the balance's), copied into headings */
  const mpsSign = balanceEl.querySelector("abbr.mps")!;

  /** How long the balance takes to count to a new amount, in ms */
  const COUNT_UP_MS = 600;
  /** The balance on screen, mid-count too; `null` before the first render */
  let shownMps: number | null = null;
  /** The animation frame of a count under way, if any */
  let countFrame = 0;

  /**
   * Shows `mps` as the owner's balance. A change after the first render
   * counts there from the amount on screen, even mid-count
   */
  const showBalance = (mps: number) => {
    mpsAmountEl.dataset.mps = String(mps);
    cancelAnimationFrame(countFrame);
    const from = shownMps;
    const show = (value: number) => {
      shownMps = value;
      mpsAmountEl.textContent = new Intl.NumberFormat().format(value);
    };
    if (from === null || from === mps) return show(mps);

    const start = performance.now();
    const step = (now: number) => {
      const progress = (now - start) / COUNT_UP_MS;
      show(countUpValue({ from, to: mps, progress }));
      if (progress < 1) countFrame = requestAnimationFrame(step);
    };
    countFrame = requestAnimationFrame(step);
  };

  /** Shows `owner`, the profile owner: who they are and what they hold */
  const showOwner = (owner: UiUser) => {
    const avatarSrc = toGravatarUrl(owner.gravatarId);
    // Assigning an equal `src` would refetch it
    if (avatar.getAttribute("src") !== avatarSrc) avatar.src = avatarSrc;
    avatar.alt = `${owner.first_name} profile picture`;
    nameEl.textContent = owner.first_name;
    showBalance(owner.mps);
    for (const { el, text } of ownerNamed) {
      el.replaceChildren(
        ...text.split(/(\[MP\])/).map((part) =>
          part === "[MP]"
            ? mpsSign.cloneNode(true)
            : part.replaceAll("[NAME]", owner.first_name)
        ),
      );
    }
    // Pair them with the same user's row on the leaderboard (src/bank/index.ts)
    avatar.style.viewTransitionName = `user-avatar-${owner.gravatarId}`;
    nameEl.style.viewTransitionName = `user-name-${owner.gravatarId}`;
    balanceEl.style.viewTransitionName = `user-info-${owner.gravatarId}`;
  };

  /** Whether a sync has succeeded since loading, so a missing owner doesn't exist */
  let synced = false;
  /** The copy last rendered, if any */
  let latest: BankStore | null = null;

  /** Renders the profile owner from `store`, or says there is no such user */
  const render = (store: BankStore) => {
    latest = store;
    const owner = store.users[profileUserId];
    profile.hidden = !owner;
    notFound.hidden = Boolean(owner) || !synced;
    if (!owner) return;

    const { viewer } = store;
    // Only creators create; nobody transfers to themselves
    createBtn.style.display = hasRole(viewer.roles, "create_mt") ? "" : "none";
    transferBtn.style.display = profileUserId === viewer.userId ? "none" : "";

    showOwner(owner);
    showBanControls(store, owner);

    transactionTemplater.clear();
    const history = userHistory(store, profileUserId, direction);
    emptyHistory.hidden = history.length > 0;
    emptyHistory.textContent = emptyHistory.dataset[direction] ?? "";
    // Instantiating nothing would render one blank card
    if (history.length > 0) {
      transactionTemplater.instantiate(
        history.map((transaction) =>
          toCardTemplate(toHistoryCard(store, transaction, profileUserId))
        ),
      );
    }
  };

  // Switching tabs only filters the copy already on screen: no navigation,
  // and no history entry, though the URL follows so a reload keeps the tab.
  // A modified click still opens the tab the browser's way
  directionTabs.forEach((tab) =>
    tab.addEventListener("click", (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      direction = parseTransactionDirection(tab.dataset.direction ?? null);
      history.replaceState(history.state, "", tab.href);
      // The current tab's pill slides over, and the cards follow it:
      // towards Sent, on the right, they leave to the left (src/style.css)
      withViewTransition(() => {
        markDirectionTab();
        if (latest) render(latest);
      }, [direction === "outgoing" ? "swipe-forward" : "swipe-back"]);
    })
  );

  // A copy changing under a rendered page animates: cards slide aside for
  // a new one, badges change in place. The first render just shows it
  subscribe((store) =>
    latest ? withViewTransition(() => render(store)) : render(store)
  );
  // An unchanged copy isn't rendered again, yet may now prove the owner
  // missing. Until a sync succeeds, a missing owner shows nothing at all
  firstSync.then(() => {
    synced = true;
    if (latest) render(latest);
  });
});

replaceProfilePicture();
renderStreakFlame();

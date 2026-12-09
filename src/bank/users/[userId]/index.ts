import { getUserInfo } from "@lib/client/getUserInfo.ts";
import { renderStreakFlame } from "@lib/client/renderStreakFlame.ts";
import { replaceProfilePicture } from "@lib/client/replaceProfilePicture.ts";
import { hasRole } from "@lib/common/roles.ts";
import { PROFILE_CACHE_KEY } from "@lib/common/profileCache.ts";
import { isSelfPenalty } from "@lib/common/selfPenalty.ts";
import { parseTransactionDirection } from "@lib/common/transactionDirection.ts";
import type {
  Balance,
  TransactionChange,
  TransactionState,
  TransactionView,
} from "@lib/server/transaction/view.ts";
import { HTMLTemplater, type TemplateElementMapper } from "@md/html-templater";
import onDomReady from "@md/on-dom-ready";
import fuzzysort from "fuzzysort";
import type { UserInfo } from "@lib/server/viewer.ts";
import { formatWhen } from "@lib/common/formatWhen.ts";
import { toAmountParts } from "@lib/common/mps.ts";
import { reasonText } from "@lib/common/reason.ts";
import BANK_METADATA_RAW from "../../meta.json" with { type: "json" };
import type { CreatedTransaction } from "./+fn.ts";

/** Adds standard transactions from {@link BANK_METADATA_RAW} to select elements and handles mode toggle */
onDomReady(async () => {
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

  /** Transaction history tab being viewed, taken from `?direction=` */
  const direction = parseTransactionDirection(
    new URLSearchParams(location.search).get("direction"),
  );
  document.querySelector(`[data-direction=${direction}]`)
    ?.setAttribute("aria-current", "page");

  // Handle balance display and create button visibility
  const userInfo = await getUserInfo();

  const getElByDatatype = <E extends Element = Element>(dataType: string) =>
    document.querySelector<E>(`[data-type=${dataType}]`);

  const createBtn = getElByDatatype<HTMLButtonElement>("create-btn")!;
  const transferBtn = getElByDatatype<HTMLButtonElement>("transfer-btn")!;
  const modeInput = getElByDatatype<HTMLInputElement>("mode-input")!;

  // Check if viewing own profile (extract userId from URL path)
  const pathMatch = location.pathname.match(/\/bank\/users\/(\d+)/);
  const profileUserId = Number(pathMatch?.[1]);
  const isOwnProfile = profileUserId === userInfo.userId;

  // Show create button if user has create_mt role
  if (hasRole(userInfo.roles, "create_mt")) {
    createBtn.style.display = "inline-block";
  }

  // Hide transfer buttons if viewing own profile (can't transfer to yourself)
  if (isOwnProfile) transferBtn.style.display = "none";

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

  /**
   * Shows the profile owner's balance from `balances`, if among them. If the
   * viewer's own balance moved, their cached profile is dropped, so the next
   * page shows it fresh.
   */
  const showBalances = (balances: Balance[]) => {
    if (balances.some(({ userId }) => userId === userInfo.userId)) {
      localStorage.removeItem(PROFILE_CACHE_KEY);
    }
    const owner = balances.find(({ userId }) => userId === profileUserId);
    const mpsAmountEl = document.querySelector<HTMLElement>(
      "#mps-balance [data-mps]",
    );
    if (!owner || !mpsAmountEl) return;
    mpsAmountEl.dataset.mps = String(owner.mps);
    mpsAmountEl.textContent = new Intl.NumberFormat().format(owner.mps);
  };

  // Handle form responses to update UI without reload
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

    showBalances(data.balances);

    // A retry may answer with a transaction listed already
    if (cards.has(data.transaction.id)) {
      updateTransactionElement(data.transaction);
      return;
    }

    // Only list it if it belongs to the tab being viewed
    if (data.transaction.direction !== direction) return;

    const element = createTransactionElement(data.transaction, userInfo);
    const container = document.getElementById("transactions-list");
    if (container && element) {
      container.insertBefore(element, container.firstChild);
    }
  };

  document.querySelectorAll<HTMLFormElement>(
    "#send-mps-form, #revoke-mps-form",
  ).forEach((form) => {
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

  // ########################################################
  // # Load transaction history loader with infinite scroll #
  // ########################################################

  const container = document.getElementById("transactions-list");
  if (!container) return;

  let offset = 0;
  const limit = 20;
  let loading = false;
  let hasMore = true;

  const userInfoPromise = getUserInfo();

  const transactionTemplater = new HTMLTemplater(
    "#transaction-template",
  );

  /** The cards listed by transaction id, to update them in place */
  const cards = new Map<
    number,
    { transaction: TransactionView; element: ChildNode }
  >();

  /**
   * Renders `transaction` as a card at the end of the list and returns it,
   * for the caller to move if it belongs elsewhere
   */
  const createTransactionElement = (
    transaction: TransactionView,
    userInfo: UserInfo,
  ): ChildNode | undefined => {
    const currentUserId = userInfo.userId;
    const canVouch = isSelfPenalty(transaction, currentUserId) ||
      (hasRole(userInfo.roles, "vouch_mt") &&
        transaction.recipient_user_id !== currentUserId &&
        transaction.created_by_user_id !== currentUserId &&
        transaction.sender_user_id !== currentUserId);
    const canRevoke = hasRole(userInfo.roles, "revoke_transaction") &&
      transaction.status !== "revoked";

    // Handle actions
    const canVouchThis = canVouch && transaction.status === "pending";

    const toSlots = (map: TemplateElementMapper): TemplateElementMapper =>
      Object.fromEntries(
        Object.entries(map).map(([k, v]) => [`[data-slot="${k}"]`, v]),
      );

    transactionTemplater.instantiate(
      toSlots({
        date: {
          textContent: formatWhen(
            new Date(transaction.created_at * 1000),
            new Date(),
          ),
        },
        "status-badge": { classList: [`badge-${transaction.status}`] },
        "status-text": transaction.status.toUpperCase() +
          (transaction.status === "pending"
            ? ` (${transaction.vouch_count}/${transaction.required_vouches})`
            : ""),
        reason: reasonText(transaction.reason),
        [transaction.direction]: { className: "" },
        creator: transaction.direction === "incoming"
          ? transaction.creator_name
          : transaction.recipient_name,
        delta: {
          classList: [`text-${transaction.delta >= 0 ? "green" : "red"}-500`],
        },
        "delta-sign": toAmountParts(transaction.delta).sign,
        "delta-amount": toAmountParts(transaction.delta).amount,
        // Remove actions if nothing can be done
        ...(!canVouchThis && !canRevoke && { actions: null }),
        "btn-vouch": canVouchThis ? { "data-id": transaction.id + "" } : null,
        "btn-revoke": canRevoke ? { "data-id": transaction.id + "" } : null,
      }),
    );

    // `instances` also holds the whitespace text nodes around the <li>
    const element = transactionTemplater.instances.findLast((node) =>
      node instanceof HTMLElement
    );
    if (element) cards.set(transaction.id, { transaction, element });
    return element;
  };

  /** Re-renders the card of a transaction whose `state` changed, in place */
  const updateTransactionElement = (state: TransactionState) => {
    const card = cards.get(state.id);
    if (!card) return;
    const element = createTransactionElement(
      { ...card.transaction, ...state },
      userInfo,
    );
    if (element) card.element.replaceWith(element);
  };

  /** Load transactions from API */
  const loadTransactions = async (): Promise<void> => {
    if (loading || !hasMore) return;

    loading = true;
    const loadingEl = document.getElementById("transactions-loading");

    if (loadingEl) loadingEl.style.display = "block";

    try {
      const response = await fetch(
        location.pathname.replace(/\/+$/, "") +
          `/transactions?limit=${limit}&offset=${offset}&direction=${direction}`,
      );
      const transactions: TransactionView[] = await response.json();

      if (transactions.length < limit) {
        hasMore = false;
      }

      const userInfo = await userInfoPromise;
      // Listing a new transaction shifts the pages, repeating one listed
      for (const transaction of transactions) {
        if (!cards.has(transaction.id)) {
          createTransactionElement(transaction, userInfo);
        }
      }

      offset += transactions.length;
    } catch (error) {
      console.error("Failed to load transactions:", error);
    } finally {
      loading = false;
      if (loadingEl) loadingEl.style.display = "none";
    }
  };

  /** Handle vouch button click */
  const handleVouch = async (transactionId: number): Promise<void> => {
    try {
      const response = await fetch(
        `/bank/transactions/${transactionId}/vouch`,
        {
          method: "POST",
        },
      );

      if (response.ok) {
        const { transaction, balances } = await response.json<
          TransactionChange
        >();
        updateTransactionElement(transaction);
        showBalances(balances);
      } else {
        const error = await response.json<{ message?: string }>();
        console.error(error);
        alert(error.message || "Failed to vouch for transaction");
      }
    } catch (error) {
      console.error("Vouch error:", error);
      alert("Failed to vouch for transaction");
    }
  };

  /** Handle revoke button click */
  const handleRevoke = async (transactionId: number): Promise<void> => {
    const reason = prompt("Reason for revocation (optional):");
    if (reason === null) return; // User cancelled

    try {
      const formData = new FormData();
      if (reason) formData.append("reason", reason);

      const response = await fetch(
        `/bank/transactions/${transactionId}/revoke`,
        { method: "POST", body: formData },
      );

      if (response.ok) {
        const { transaction, balances } = await response.json<
          TransactionChange
        >();
        updateTransactionElement(transaction);
        showBalances(balances);
      } else {
        const error = await response.json<{ message?: string }>();
        alert(error.message || "Failed to revoke transaction");
      }
    } catch (error) {
      console.error("Revoke error:", error);
      alert("Failed to revoke transaction");
    }
  };

  // Load initial transactions
  loadTransactions();

  // Infinite scroll
  const sentinel = document.getElementById("transactions-sentinel");
  if (sentinel) {
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) loadTransactions();
    });
    observer.observe(sentinel);
  }

  // Event delegation for vouch/revoke buttons
  container.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    const buttonType = target.getAttribute("data-slot");
    if (buttonType === "btn-vouch") {
      const id = parseInt(target.getAttribute("data-id") || "0", 10);
      if (id) handleVouch(id);
    } else if (buttonType === "btn-revoke") {
      const id = parseInt(target.getAttribute("data-id") || "0", 10);
      if (id) handleRevoke(id);
    }
  });

  // ##############################
  // # Ban / unban control toggle #
  // ##############################

  const banControls = document.getElementById("ban-controls");
  if (banControls) {
    const targetIsBanned = banControls.dataset.banned === "true";
    const targetUserId = Number(banControls.dataset.userId);
    const viewerCanBan = hasRole(userInfo.roles, "ban_users") &&
      targetUserId !== userInfo.userId;

    const banForm = banControls.querySelector<HTMLFormElement>(
      "[data-role=ban-form]",
    );
    const unbanForm = banControls.querySelector<HTMLFormElement>(
      "[data-role=unban-form]",
    );
    const banner = banControls.querySelector<HTMLElement>(
      "[data-role=banned-banner]",
    );

    if (banner) banner.hidden = !targetIsBanned;

    if (viewerCanBan) {
      banControls.hidden = false;
      if (banForm) banForm.hidden = targetIsBanned;
      if (unbanForm) unbanForm.hidden = !targetIsBanned;
    } else if (targetIsBanned) {
      // Non-admins still see the banner so the profile is honest about it
      banControls.hidden = false;
    }

    const onBanResponse = (toastKey: string) => (e: Event) => {
      if (!(e instanceof CustomEvent)) return;
      if (!e.detail?.success) return;
      // Reload to refresh the server-rendered ban banner / button state.
      // Carry the toast key in the URL so it survives the reload — the
      // X-Toast event fires before the reload and would otherwise be lost.
      const url = new URL(location.href);
      url.searchParams.set("toast", toastKey);
      location.assign(url.toString());
    };
    banForm?.addEventListener("form-response", onBanResponse("user_banned"));
    unbanForm?.addEventListener(
      "form-response",
      onBanResponse("user_unbanned"),
    );
  }
});

replaceProfilePicture();
renderStreakFlame();

// The balance is rendered into the HTML, so a back/forward cache restore
// would show it as it was when the user left
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});

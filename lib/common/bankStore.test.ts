/// <reference lib="deno.ns" />
/// <reference path="../../src/types.d.ts" />
import type {
  SyncedTransaction,
  SyncPayload,
} from "@lib/server/sync/payload.ts";
import type { UserInfo } from "@lib/server/viewer.ts";
import { assertEquals } from "@std/assert";
import {
  applyCreated,
  applyTransactionChange,
  askCandidates,
  type BankStore,
  checkViewer,
  decideProbe,
  decideStore,
  isDrifted,
  leaderboard,
  mergeSync,
  parseStore,
  retryDelay,
  searchUsers,
  toHistoryCard,
  userHistory,
} from "./bankStore.ts";
import { getTransactionDirection } from "./transactionDirection.ts";

/** A fixed instant, in epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
/** The viewer hint of {@link VIEWER}: user 2 at session version 0 */
const VIEWER_KEY = "2.0";

/** Role bits (see `roles` in meta.json) */
const VOUCH_MT = 1 << 2;
const REVOKE_TRANSACTION = 1 << 6;

const VIEWER: UserInfo = {
  userId: 2,
  email: "samuel@example.com",
  roles: VOUCH_MT,
  gravatarId: "g2",
  first_name: "Samuel",
  last_name: "Sebald",
  mps: 100,
  reserved_mps: 0,
  created_at: 0,
  referrer: 1,
  referrer_name: "Mauritz Dressler",
  invited_count: 0,
  streak_days: 1,
  streak_at: null,
};

const user = (
  id: number,
  first_name: string,
  mps: number,
  overrides: Partial<UiUser> = {},
): UiUser => ({
  id,
  first_name,
  last_name: "Doe",
  mps,
  gravatarId: `g${id}`,
  banned: false,
  mayVouch: true,
  ...overrides,
});

const transaction = (
  id: number,
  overrides: Partial<SyncedTransaction> = {},
): SyncedTransaction => ({
  id,
  recipient_user_id: 3,
  sender_user_id: null,
  created_by_user_id: 1,
  delta: 10,
  reason: "Gym",
  transaction_type: "mint",
  status: "active",
  required_vouches: 2,
  vouch_count: 2,
  created_at: 1000 + id,
  revoked_by_user_id: null,
  revoked_at: null,
  revoke_reason: null,
  ...overrides,
});

const payload = (overrides: Partial<SyncPayload> = {}): SyncPayload => ({
  cursor: "1.2.0.10",
  full: true,
  viewer: VIEWER,
  users: [],
  transactions: [],
  vouches: [],
  counts: { users: 0, transactions: 0, vouches: 0 },
  events: [],
  ...overrides,
});

const byId = <T extends { id: number }>(rows: T[]) =>
  Object.fromEntries(rows.map((row) => [row.id, row]));

const store = (overrides: Partial<BankStore> = {}): BankStore => ({
  viewerKey: VIEWER_KEY,
  cursor: "1.2.0.10",
  syncedAt: NOW,
  viewer: VIEWER,
  users: {},
  transactions: {},
  vouches: {},
  ...overrides,
});

Deno.test("decideStore: without a viewer hint, the session is probed before anything is shown", () => {
  // A session from before the hint existed has none, yet may be live
  assertEquals(decideStore(null, store()), { action: "probe" });
  assertEquals(decideStore(null, null), { action: "probe" });
});

Deno.test("decideProbe: a live session's answer brought the hint: it is adopted", () => {
  assertEquals(decideProbe(200, VIEWER_KEY), {
    action: "adopt",
    viewerKey: VIEWER_KEY,
  });
});

Deno.test("decideProbe: no live session means logged out", () => {
  assertEquals(decideProbe(401, null), { action: "logged-out" });
});

Deno.test("decideProbe: an answer without the hint means logged out, never another probe", () => {
  // Reloading would only probe again, forever
  assertEquals(decideProbe(200, null), { action: "logged-out" });
});

Deno.test("decideProbe: a banned viewer is banned", () => {
  assertEquals(decideProbe(403, null), { action: "banned" });
});

Deno.test("decideProbe: no answer, or a failed one, tells nothing: try again later", () => {
  for (const status of [null, 500, 503]) {
    assertEquals(decideProbe(status, null), { action: "retry" }, `${status}`);
  }
});

Deno.test("decideStore: the viewer's own copy is used", () => {
  const own = store();
  assertEquals(decideStore(VIEWER_KEY, own), { action: "use", store: own });
});

Deno.test("decideStore: another viewer's copy is never used", () => {
  // Another user, or the same one after logging out everywhere
  assertEquals(decideStore("5.0", store()), { action: "use", store: null });
  assertEquals(decideStore("2.1", store()), { action: "use", store: null });
});

Deno.test("decideStore: nothing stored means starting empty", () => {
  assertEquals(decideStore(VIEWER_KEY, null), { action: "use", store: null });
});

Deno.test("parseStore: reads back a stored copy", () => {
  const stored = store({ users: byId([user(3, "Selina", 10)]) });
  assertEquals(parseStore(JSON.stringify(stored)), stored);
});

Deno.test("parseStore: nothing, junk or a partial copy is no copy", () => {
  const { cursor: _, ...withoutCursor } = store();
  // Before every member's vouches synced, a copy held the viewer's alone
  const { vouches: __, ...ownVouchesOnly } = store();
  for (
    const raw of [
      null,
      "",
      "{",
      "null",
      "[]",
      JSON.stringify(withoutCursor),
      JSON.stringify({ ...store(), vouches: [] }),
      JSON.stringify({ ...ownVouchesOnly, vouched: [7] }),
      JSON.stringify({ ...store(), users: null }),
      JSON.stringify({ ...store(), viewer: null }),
    ]
  ) {
    assertEquals(parseStore(raw), null, String(raw));
  }
});

Deno.test("mergeSync: a full answer replaces the copy", () => {
  const old = store({
    users: byId([user(3, "Selina", 10), user(9, "Gone", 1)]),
    transactions: byId([transaction(7)]),
    vouches: { 7: [2] },
  });

  const merged = mergeSync(
    old,
    payload({
      cursor: "1.2.0.12",
      users: [user(3, "Selina", 20)],
      transactions: [transaction(8)],
      vouches: [{ transaction_id: 8, voucher_user_id: 3 }],
    }),
    VIEWER_KEY,
    NOW + 1,
  );

  assertEquals(merged, {
    viewerKey: VIEWER_KEY,
    cursor: "1.2.0.12",
    syncedAt: NOW + 1,
    viewer: VIEWER,
    users: byId([user(3, "Selina", 20)]),
    transactions: byId([transaction(8)]),
    vouches: { 8: [3] },
  });
});

Deno.test("mergeSync: a partial answer merges its rows in by id", () => {
  const old = store({
    users: byId([user(3, "Selina", 10), user(4, "Alina", 5)]),
    transactions: byId([transaction(7), transaction(8)]),
    vouches: { 7: [2] },
  });
  const viewer = { ...VIEWER, mps: 90 };

  const merged = mergeSync(
    old,
    payload({
      full: false,
      cursor: "1.2.0.12",
      viewer,
      users: [user(3, "Lina", 10)],
      transactions: [transaction(8, { status: "revoked" }), transaction(9)],
      vouches: [
        { transaction_id: 9, voucher_user_id: 2 },
        { transaction_id: 7, voucher_user_id: 3 },
      ],
    }),
    VIEWER_KEY,
    NOW + 1,
  );

  assertEquals(merged, {
    viewerKey: VIEWER_KEY,
    cursor: "1.2.0.12",
    syncedAt: NOW + 1,
    viewer,
    users: byId([user(3, "Lina", 10), user(4, "Alina", 5)]),
    transactions: byId([
      transaction(7),
      transaction(8, { status: "revoked" }),
      transaction(9),
    ]),
    vouches: { 7: [2, 3], 9: [2] },
  });
});

Deno.test("mergeSync: a vouch sent again is held once", () => {
  // A row changed after the server read its version comes twice
  const merged = mergeSync(
    store({ vouches: { 7: [2] } }),
    payload({
      full: false,
      vouches: [{ transaction_id: 7, voucher_user_id: 2 }],
    }),
    VIEWER_KEY,
    NOW,
  );

  assertEquals(merged.vouches, { 7: [2] });
});

Deno.test("mergeSync: a partial answer without a copy is merged into an empty one", () => {
  const merged = mergeSync(
    null,
    payload({ full: false, users: [user(3, "Selina", 10)] }),
    VIEWER_KEY,
    NOW,
  );

  assertEquals(merged.users, byId([user(3, "Selina", 10)]));
});

Deno.test("isDrifted: a copy holding what the server counts is in sync", () => {
  const held = store({
    users: byId([user(3, "Selina", 10)]),
    transactions: byId([transaction(7), transaction(8)]),
    vouches: { 7: [2, 3] },
  });

  assertEquals(
    isDrifted(held, { users: 1, transactions: 2, vouches: 2 }),
    false,
  );
  assertEquals(
    isDrifted(held, { users: 2, transactions: 2, vouches: 2 }),
    true,
  );
  assertEquals(
    isDrifted(held, { users: 1, transactions: 3, vouches: 2 }),
    true,
  );
  assertEquals(
    isDrifted(held, { users: 1, transactions: 2, vouches: 1 }),
    true,
  );
});

Deno.test("leaderboard: richest first, ties by id, banned users included", () => {
  const held = store({
    users: byId([
      user(5, "Charlotte", 10),
      user(1, "Mauritz", 500),
      user(3, "Selina", 10),
      user(4, "Alina", 20, { banned: true }),
    ]),
  });

  assertEquals(leaderboard(held).map(({ id }) => id), [1, 4, 3, 5]);
});

Deno.test("searchUsers: matches first or last name, ignoring case", () => {
  const users = [
    user(1, "Mauritz", 500, { last_name: "Dressler" }),
    user(3, "Selina", 10, { last_name: "Fischer" }),
    user(4, "Alina", 20, { last_name: "Sebald" }),
  ];

  assertEquals(searchUsers(users, "lin").map(({ id }) => id), [3, 4]);
  assertEquals(searchUsers(users, "DRESS").map(({ id }) => id), [1]);
  assertEquals(searchUsers(users, "  fisch ").map(({ id }) => id), [3]);
  assertEquals(searchUsers(users, "").map(({ id }) => id), [1, 3, 4]);
});

Deno.test("searchUsers: never matches what isn't a name", () => {
  const users = [user(3, "Selina", 10)];
  assertEquals(searchUsers(users, "g3"), []);
  assertEquals(searchUsers(users, "@"), []);
});

/** User 3's transactions of every kind, and one not theirs */
const HISTORY = [
  transaction(1, { created_at: 100 }), // mint to 3
  transaction(2, {
    created_at: 300,
    transaction_type: "transfer",
    sender_user_id: 4,
  }), // received from 4
  transaction(3, {
    created_at: 200,
    transaction_type: "transfer",
    sender_user_id: 3,
    recipient_user_id: 4,
  }), // sent to 4
  transaction(4, {
    created_at: 400,
    sender_user_id: 3,
    recipient_user_id: 4,
  }), // a mint to 4 that names 3 as sender: not 3's
  transaction(5, { created_at: 500, recipient_user_id: 4 }), // not 3's
  transaction(6, { created_at: 300, status: "revoked" }), // revoked mint to 3
];

Deno.test("userHistory: received are the transactions to the user, newest first", () => {
  const held = store({ transactions: byId(HISTORY) });

  assertEquals(userHistory(held, 3, "incoming").map(({ id }) => id), [
    6,
    2,
    1,
  ]);
});

Deno.test("userHistory: sent are the transfers from the user, newest first", () => {
  const held = store({ transactions: byId(HISTORY) });

  assertEquals(userHistory(held, 3, "outgoing").map(({ id }) => id), [3]);
});

Deno.test("userHistory: each listed transaction is on the side its direction says", () => {
  const held = store({ transactions: byId(HISTORY) });

  for (const direction of ["incoming", "outgoing"] as const) {
    for (const listed of userHistory(held, 3, direction)) {
      assertEquals(getTransactionDirection(listed, 3), direction);
    }
  }
});

/** The users the history cards name */
const USERS = byId([
  user(1, "Mauritz", 500),
  user(2, "Samuel", 100),
  user(3, "Selina", 10),
]);

Deno.test("toHistoryCard: names the creator on received, the recipient on sent", () => {
  const held = store({ users: USERS });
  const sent = transaction(3, {
    transaction_type: "transfer",
    sender_user_id: 3,
    recipient_user_id: 1,
    created_by_user_id: 3,
  });

  assertEquals(toHistoryCard(held, transaction(1), 3).counterparty, "Mauritz");
  assertEquals(toHistoryCard(held, sent, 3).counterparty, "Mauritz");
  assertEquals(toHistoryCard(held, sent, 3).direction, "outgoing");
});

Deno.test("toHistoryCard: the Bank by its name, a user the copy lacks as Unknown", () => {
  const held = store({ users: USERS });

  assertEquals(
    toHistoryCard(held, transaction(1, { created_by_user_id: 0 }), 3)
      .counterparty,
    "the Bank",
  );
  assertEquals(
    toHistoryCard(held, transaction(1, { created_by_user_id: 77 }), 3)
      .counterparty,
    "Unknown",
  );
});

Deno.test("toHistoryCard: an active transaction, the normal case, has no status to show", () => {
  const held = store({ users: USERS });

  assertEquals(toHistoryCard(held, transaction(1), 3).status, {
    kind: "active",
  });
});

Deno.test("toHistoryCard: a revoked transaction shows as revoked", () => {
  const held = store({ users: USERS });

  assertEquals(
    toHistoryCard(held, transaction(1, { status: "revoked" }), 3).status,
    { kind: "revoked" },
  );
});

Deno.test("toHistoryCard: a pending one the viewer can't vouch for shows its vouches", () => {
  const withoutRole = store({
    users: USERS,
    viewer: { ...VIEWER, roles: 0 },
  });

  assertEquals(
    toHistoryCard(
      withoutRole,
      transaction(1, { status: "pending", vouch_count: 1 }),
      3,
    ).status,
    { kind: "pending", vouches: 1, required: 2 },
  );
});

Deno.test("toHistoryCard: a voucher may vouch for others' pending transactions, once", () => {
  const pending = transaction(1, { status: "pending", vouch_count: 1 });
  const held = store({ users: USERS });

  assertEquals(toHistoryCard(held, pending, 3).status, {
    kind: "vouchable",
    vouches: 1,
    required: 2,
  });
  assertEquals(
    toHistoryCard(store({ users: USERS, vouches: { 1: [2] } }), pending, 3)
      .status,
    { kind: "vouched", vouches: 1, required: 2 },
  );
});

Deno.test("toHistoryCard: no vouching for a transaction one is party to", () => {
  const held = store({ users: USERS });
  const pending = { status: "pending", vouch_count: 1 } as const;

  for (
    const party of [
      { recipient_user_id: 2 },
      { created_by_user_id: 2 },
      { transaction_type: "transfer", sender_user_id: 2 },
    ] as const
  ) {
    assertEquals(
      toHistoryCard(held, transaction(1, { ...pending, ...party }), 3)
        .status.kind,
      "pending",
      JSON.stringify(party),
    );
  }
});

Deno.test("toHistoryCard: the loser of a negative mint may accept it without the role", () => {
  const held = store({ users: USERS, viewer: { ...VIEWER, roles: 0 } });
  const penalty = transaction(1, {
    status: "pending",
    delta: -50,
    recipient_user_id: 2,
  });

  assertEquals(toHistoryCard(held, penalty, 2).status.kind, "vouchable");
});

Deno.test("toHistoryCard: a pending one's creator and recipient may ask for vouches", () => {
  const held = store({ users: USERS });
  const pending = { status: "pending" } as const;

  for (
    const party of [{ created_by_user_id: 2 }, { recipient_user_id: 2 }]
  ) {
    assertEquals(
      toHistoryCard(held, transaction(1, { ...pending, ...party }), 3)
        .canAsk,
      true,
      JSON.stringify(party),
    );
  }
  assertEquals(
    toHistoryCard(held, transaction(1, pending), 3).canAsk,
    false,
    "an outsider",
  );
  assertEquals(
    toHistoryCard(held, transaction(1, { created_by_user_id: 2 }), 3).canAsk,
    false,
    "an active one",
  );
});

Deno.test("askCandidates: who may vouch, already vouched last, never parties, the banned or the asker", () => {
  const held = store({
    users: byId([
      user(1, "Mauritz", 0),
      user(2, "Samuel", 0),
      user(3, "Selina", 0),
      user(4, "Alina", 0),
      user(5, "Charlotte", 0),
      user(6, "Linda", 0, { mayVouch: false }),
      user(7, "Banned", 0, { banned: true }),
    ]),
    // Alina vouched already
    vouches: { 1: [4] },
  });
  // Selina's pending mint to Samuel, who asks
  const pending = transaction(1, {
    status: "pending",
    recipient_user_id: 2,
    created_by_user_id: 3,
  });

  assertEquals(
    askCandidates(held, pending, 2).map((
      { user, vouched },
    ) => [user.first_name, vouched]),
    [["Charlotte", false], ["Mauritz", false], ["Alina", true]],
  );
});

Deno.test("toHistoryCard: revokers may revoke what isn't revoked yet", () => {
  const revoker = store({
    users: USERS,
    viewer: { ...VIEWER, roles: REVOKE_TRANSACTION },
  });

  assertEquals(toHistoryCard(revoker, transaction(1), 3).canRevoke, true);
  assertEquals(
    toHistoryCard(revoker, transaction(1, { status: "revoked" }), 3)
      .canRevoke,
    false,
  );
  assertEquals(
    toHistoryCard(store({ users: USERS }), transaction(1), 3).canRevoke,
    false,
  );
});

Deno.test("checkViewer: the page's own viewer carries on", () => {
  assertEquals(checkViewer(VIEWER_KEY, VIEWER_KEY), { action: "keep" });
});

Deno.test("checkViewer: logged out meanwhile means leaving for the login page", () => {
  assertEquals(checkViewer(VIEWER_KEY, null), { action: "logged-out" });
});

Deno.test("checkViewer: someone else logged in meanwhile means reloading", () => {
  // Another user, or the same one after logging out everywhere
  assertEquals(checkViewer(VIEWER_KEY, "5.0"), { action: "reload" });
  assertEquals(checkViewer(VIEWER_KEY, "2.1"), { action: "reload" });
});

Deno.test("applyCreated: holds the created transaction and the balances it moved", () => {
  const held = store({ users: USERS });
  const created = transaction(9, {
    transaction_type: "transfer",
    sender_user_id: 2,
    created_by_user_id: 2,
    delta: 60,
  });

  const applied = applyCreated(held, {
    transaction: {
      ...created,
      creator_name: "Samuel",
      sender_name: "Samuel",
      recipient_name: "Selina",
      direction: "incoming",
    },
    balances: [
      { userId: 2, mps: 40, reserved_mps: 0 },
      { userId: 3, mps: 70, reserved_mps: 0 },
    ],
  });

  // Only the transaction's own columns, not how one page listed it
  assertEquals(applied.transactions[9], created);
  assertEquals(applied.users[2].mps, 40);
  assertEquals(applied.users[3].mps, 70);
  assertEquals([applied.viewer.mps, applied.viewer.reserved_mps], [40, 0]);
  // What a sync brings stays the sync's to tell: the cursor is untouched
  assertEquals(applied.cursor, held.cursor);
});

Deno.test("applyTransactionChange: updates the transaction's state and balances", () => {
  const held = store({
    users: USERS,
    transactions: byId([transaction(1, { status: "pending", vouch_count: 1 })]),
  });

  const applied = applyTransactionChange(held, {
    transaction: {
      id: 1,
      status: "active",
      vouch_count: 2,
      required_vouches: 2,
    },
    balances: [{ userId: 3, mps: 20, reserved_mps: 0 }],
  }, { vouched: true });

  assertEquals(
    applied.transactions[1],
    transaction(1, { status: "active", vouch_count: 2 }),
  );
  assertEquals(applied.users[3].mps, 20);
  assertEquals(applied.vouches, { 1: [2] });
  assertEquals(
    toHistoryCard(applied, applied.transactions[1], 3).status,
    { kind: "active" },
  );
});

Deno.test("applyTransactionChange: a revocation adds no vouch", () => {
  const held = store({ transactions: byId([transaction(1)]) });

  const applied = applyTransactionChange(held, {
    transaction: {
      id: 1,
      status: "revoked",
      vouch_count: 2,
      required_vouches: 2,
    },
    balances: [],
  }, { vouched: false });

  assertEquals(applied.transactions[1].status, "revoked");
  assertEquals(applied.vouches, {});
});

Deno.test("applyTransactionChange: a transaction the copy lacks waits for the sync", () => {
  const held = store();

  const applied = applyTransactionChange(held, {
    transaction: {
      id: 1,
      status: "active",
      vouch_count: 2,
      required_vouches: 2,
    },
    balances: [{ userId: 77, mps: 5, reserved_mps: 0 }],
  }, { vouched: true });

  assertEquals(applied.transactions, {});
  assertEquals(applied.users, {});
  assertEquals(applied.vouches, { 1: [2] });
});

Deno.test("retryDelay: backs off from 2 s to a 30 s cap", () => {
  assertEquals([1, 2, 3, 4, 5, 50].map(retryDelay), [
    2_000,
    5_000,
    15_000,
    30_000,
    30_000,
    30_000,
  ]);
});

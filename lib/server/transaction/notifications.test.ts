/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import {
  type NotifiedTransaction,
  toTransactionNotifications,
} from "./notifications.ts";

const ORIGIN = "https://mannr.org";
const MAURITZ = 1, SAMUEL = 2, SELINA = 3, ALINA = 4;
const NAMES: Record<number, string> = {
  [MAURITZ]: "Mauritz",
  [SAMUEL]: "Samuel",
  [SELINA]: "Selina",
  [ALINA]: "Alina",
};
const nameOf = (userId: number) => NAMES[userId];
/** "Exercise" and "Lazy" are standard transactions 19 and 4 in meta.json */
const EXERCISE = "id:19", LAZY = "id:4";

/** A transaction with id 7, Alina as subject, unless overridden */
const transaction = (
  overrides: Partial<NotifiedTransaction>,
): NotifiedTransaction => ({
  id: 7,
  transaction_type: "mint",
  delta: 50,
  reason: EXERCISE,
  recipient_user_id: ALINA,
  sender_user_id: null,
  created_by_user_id: SELINA,
  required_vouches: 2,
  ...overrides,
});

/** The parts of each notification worth comparing: who, and what it says */
const said = (notifications: ReturnType<typeof toTransactionNotifications>) =>
  notifications.map(({ userId, notification: { title, body } }) => ({
    userId,
    title,
    body,
  }));

// Creating

Deno.test("created: a transfer notifies the recipient of the MPs they got", () => {
  const transfer = transaction({
    transaction_type: "transfer",
    sender_user_id: SAMUEL,
    created_by_user_id: SAMUEL,
    required_vouches: 0,
  });

  assertEquals(
    said(toTransactionNotifications(
      { type: "created", transaction: transfer, active: true, vouchCount: 0 },
      SAMUEL,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: ALINA,
      title: "+50 MPs",
      body: "Samuel sent you 50 MPs: Exercise",
    }],
  );
});

Deno.test("created: taking MPs by transfer notifies whoever lost them", () => {
  // A negative transfer is stored the other way round: Alina sends to Samuel
  const taken = transaction({
    transaction_type: "transfer",
    reason: LAZY,
    sender_user_id: ALINA,
    recipient_user_id: SAMUEL,
    created_by_user_id: SAMUEL,
    required_vouches: 0,
  });

  assertEquals(
    said(toTransactionNotifications(
      { type: "created", transaction: taken, active: true, vouchCount: 0 },
      SAMUEL,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: ALINA,
      title: "-50 MPs",
      body: "Samuel took 50 MPs from you: Lazy",
    }],
  );
});

Deno.test("created: a pending mint asks its subject to round up vouches", () => {
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "created",
        transaction: transaction({}),
        active: false,
        vouchCount: 1,
      },
      SELINA,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: ALINA,
      title: "Vouches needed",
      body: "Selina minted you +50 MPs for Exercise. Round up 1 more vouch.",
    }],
  );
});

Deno.test("created: the vouches still needed are counted, in plural too", () => {
  const big = transaction({
    delta: -1000,
    reason: "Lost a bet",
    required_vouches: 4,
  });
  const [{ notification }] = toTransactionNotifications(
    { type: "created", transaction: big, active: false, vouchCount: 1 },
    SELINA,
    nameOf,
    ORIGIN,
  );
  assertEquals(
    notification.body,
    "Selina minted you -1,000 MPs for Lost a bet. Round up 3 more vouches.",
  );
});

Deno.test("created: minting for yourself notifies nobody", () => {
  for (const delta of [50, -50]) {
    const own = transaction({ delta, created_by_user_id: ALINA });
    assertEquals(
      toTransactionNotifications(
        { type: "created", transaction: own, active: delta < 0, vouchCount: 0 },
        ALINA,
        nameOf,
        ORIGIN,
      ),
      [],
      `delta ${delta}`,
    );
  }
});

// Vouching

Deno.test("vouched: a vouch short of approval tells the creator the count", () => {
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "vouched",
        transaction: transaction({ created_by_user_id: SAMUEL }),
        vouchCount: 1,
        approved: false,
        activated: false,
      },
      SELINA,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: SAMUEL,
      title: "1/2 vouches",
      body: "Selina vouched for your mint to Alina: +50 MPs for Exercise",
    }],
  );
});

Deno.test("vouched: the approving vouch tells the subject and the creator", () => {
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "vouched",
        transaction: transaction({ created_by_user_id: SAMUEL }),
        vouchCount: 2,
        approved: true,
        activated: true,
      },
      SELINA,
      nameOf,
      ORIGIN,
    )),
    [
      { userId: ALINA, title: "+50 MPs", body: "Vouched through: Exercise" },
      {
        userId: SAMUEL,
        title: "Mint approved",
        body: "Your mint to Alina went through: +50 MPs for Exercise",
      },
    ],
  );
});

Deno.test("vouched: a subject accepting their own penalty only tells the creator", () => {
  const penalty = transaction({
    delta: -50,
    reason: LAZY,
    created_by_user_id: SAMUEL,
  });
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "vouched",
        transaction: penalty,
        vouchCount: 1,
        approved: true,
        activated: true,
      },
      ALINA,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: SAMUEL,
      title: "Mint approved",
      body: "Your mint to Alina went through: -50 MPs for Lazy",
    }],
  );
});

Deno.test("vouched: a creator who's also the subject hears it once", () => {
  const own = transaction({ created_by_user_id: ALINA });
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "vouched",
        transaction: own,
        vouchCount: 2,
        approved: true,
        activated: true,
      },
      SELINA,
      nameOf,
      ORIGIN,
    )),
    [{ userId: ALINA, title: "+50 MPs", body: "Vouched through: Exercise" }],
  );
});

Deno.test("vouched: progress on your mint to yourself says so", () => {
  const own = transaction({ created_by_user_id: ALINA });
  const [{ notification }] = toTransactionNotifications(
    {
      type: "vouched",
      transaction: own,
      vouchCount: 1,
      approved: false,
      activated: false,
    },
    SELINA,
    nameOf,
    ORIGIN,
  );
  assertEquals(
    notification.body,
    "Selina vouched for your mint to yourself: +50 MPs for Exercise",
  );
});

Deno.test("vouched: a vouch meeting the threshold as another activated the mint is silent", () => {
  // The activating vouch announces it; a "2/2" sharing its tag could
  // otherwise replace that "approved"
  assertEquals(
    toTransactionNotifications(
      {
        type: "vouched",
        transaction: transaction({ created_by_user_id: SAMUEL }),
        vouchCount: 2,
        approved: true,
        activated: false,
      },
      SELINA,
      nameOf,
      ORIGIN,
    ),
    [],
  );
});

// Revoking

Deno.test("revoked: reversing a transfer tells both parties what it did to them", () => {
  const transfer = transaction({
    transaction_type: "transfer",
    sender_user_id: SAMUEL,
    created_by_user_id: SAMUEL,
    required_vouches: 0,
  });
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "revoked",
        transaction: transfer,
        wasActive: true,
        revokeReason: null,
      },
      MAURITZ,
      nameOf,
      ORIGIN,
    )),
    [
      { userId: ALINA, title: "-50 MPs", body: "Mauritz revoked Exercise" },
      { userId: SAMUEL, title: "+50 MPs", body: "Mauritz revoked Exercise" },
    ],
  );
});

Deno.test("revoked: reversing a mint tells the subject and the creator", () => {
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "revoked",
        transaction: transaction({}),
        wasActive: true,
        revokeReason: null,
      },
      MAURITZ,
      nameOf,
      ORIGIN,
    )),
    [
      { userId: ALINA, title: "-50 MPs", body: "Mauritz revoked Exercise" },
      {
        userId: SELINA,
        title: "Mint revoked",
        body: "Mauritz revoked your mint to Alina: +50 MPs for Exercise",
      },
    ],
  );
});

Deno.test("revoked: a pending mint only tells the creator; no MPs moved", () => {
  assertEquals(
    said(toTransactionNotifications(
      {
        type: "revoked",
        transaction: transaction({}),
        wasActive: false,
        revokeReason: null,
      },
      MAURITZ,
      nameOf,
      ORIGIN,
    )),
    [{
      userId: SELINA,
      title: "Mint revoked",
      body: "Mauritz revoked your mint to Alina: +50 MPs for Exercise",
    }],
  );
});

Deno.test("revoked: the revoker hears nothing of their own revocation", () => {
  assertEquals(
    toTransactionNotifications(
      {
        type: "revoked",
        transaction: transaction({}),
        wasActive: false,
        revokeReason: null,
      },
      SELINA,
      nameOf,
      ORIGIN,
    ),
    [],
  );
});

Deno.test("revoked: the revoker's reason is passed on", () => {
  const [subject, creator] = toTransactionNotifications(
    {
      type: "revoked",
      transaction: transaction({}),
      wasActive: true,
      revokeReason: "Never happened",
    },
    MAURITZ,
    nameOf,
    ORIGIN,
  );
  assertEquals(
    subject.notification.body,
    'Mauritz revoked Exercise: "Never happened"',
  );
  assertEquals(
    creator.notification.body,
    'Mauritz revoked your mint to Alina: +50 MPs for Exercise: "Never happened"',
  );
});

// Every notification

Deno.test("every notification opens the subject's page and is tagged by transaction", () => {
  const notifications = toTransactionNotifications(
    {
      type: "vouched",
      transaction: transaction({ created_by_user_id: SAMUEL }),
      vouchCount: 2,
      approved: true,
      activated: true,
    },
    SELINA,
    nameOf,
    "http://localhost:8081",
  );
  for (const { notification } of notifications) {
    assertEquals(notification.navigate, "http://localhost:8081/bank/users/4");
    assertEquals(notification.tag, "tx-7");
  }
});

/// <reference lib="deno.ns" />
/// <reference path="../../../src/types.d.ts" />
import { assertEquals } from "@std/assert";
import { planAsk, toAskNotification } from "./ask.ts";

/** Role bits (see `roles` in meta.json): access, and access plus vouching */
const ACCESS = 1;
const VOUCHER = 1 | 1 << 2;

/** A pending mint of 20 to user 2 by user 5, one of two vouches in */
const MINT = {
  id: 12,
  transaction_type: "mint",
  delta: 20,
  reason: "Fixed the boiler with a spoon",
  recipient_user_id: 2,
  created_by_user_id: 5,
  sender_user_id: null,
  vouch_count: 1,
  required_vouches: 2,
} as const;

const user = (
  id: number,
  roles = VOUCHER,
  banned_at: number | null = null,
) => ({
  id,
  roles,
  banned_at,
});

Deno.test("planAsk: voucher-ready users with notifications are asked", () => {
  assertEquals(
    planAsk({
      transaction: MINT,
      askerId: 2,
      requested: [3, 4],
      users: [user(3), user(4)],
      vouchers: [],
      reachable: [3, 4],
    }),
    { asked: [3, 4], withoutNotifications: [], skipped: [] },
  );
});

Deno.test("planAsk: those without notifications are reported, to be told in person", () => {
  assertEquals(
    planAsk({
      transaction: MINT,
      askerId: 2,
      requested: [3, 4],
      users: [user(3), user(4)],
      vouchers: [],
      reachable: [3],
    }),
    { asked: [3], withoutNotifications: [4], skipped: [] },
  );
});

Deno.test("planAsk: whoever may not vouch now is skipped, never asked", () => {
  assertEquals(
    planAsk({
      transaction: MINT,
      askerId: 2,
      // A voucher who vouched meanwhile, one without the role, a banned
      // one, the parties, and someone who doesn't exist
      requested: [1, 3, 6, 2, 5, 99],
      users: [user(1), user(3, ACCESS), user(6, VOUCHER, 1), user(2), user(5)],
      vouchers: [1],
      reachable: [1, 3, 6, 2, 5],
    }),
    { asked: [], withoutNotifications: [], skipped: [1, 3, 6, 2, 5, 99] },
  );
});

Deno.test("planAsk: someone asked twice in one request is asked once", () => {
  assertEquals(
    planAsk({
      transaction: MINT,
      askerId: 2,
      requested: [3, 3],
      users: [user(3)],
      vouchers: [],
      reachable: [3],
    }).asked,
    [3],
  );
});

Deno.test("planAsk: the loser of a negative mint, who may accept it, isn't asked by themselves", () => {
  assertEquals(
    planAsk({
      transaction: { ...MINT, delta: -20 },
      askerId: 2,
      requested: [2],
      users: [user(2, ACCESS)],
      vouchers: [],
      reachable: [2],
    }).skipped,
    [2],
  );
});

Deno.test("toAskNotification: says who asks, for what, and how far it is", () => {
  assertEquals(
    toAskNotification({
      transaction: MINT,
      askerName: "Samuel",
      subjectName: "Samuel",
      origin: "https://mannr.org",
    }),
    {
      title: "Samuel asks for your vouch",
      body: "Samuel: +MP 20 for Fixed the boiler with a spoon (1/2 vouches)",
      navigate: "https://mannr.org/bank/users/2",
      tag: "ask-12",
      // Asked again within the hour, it no longer buzzes
      quietWithin: 3600,
    },
  );
});

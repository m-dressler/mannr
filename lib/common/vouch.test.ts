/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import { mayVouchFor } from "./vouch.ts";

/** A pending mint of 50 to user 2, created by user 1 */
const MINT = {
  transaction_type: "mint",
  delta: 50,
  recipient_user_id: 2,
  created_by_user_id: 1,
  sender_user_id: null,
} as const;

/** A transfer of 10 from user 1 to user 2 */
const TRANSFER = {
  transaction_type: "transfer",
  delta: 10,
  recipient_user_id: 2,
  created_by_user_id: 1,
  sender_user_id: 1,
} as const;

Deno.test("mayVouchFor: a voucher outside the transaction may vouch", () => {
  assertEquals(mayVouchFor(MINT, { userId: 3, hasVouchRole: true }), true);
});

Deno.test("mayVouchFor: without the vouch role, nobody outside may", () => {
  assertEquals(mayVouchFor(MINT, { userId: 3, hasVouchRole: false }), false);
});

Deno.test("mayVouchFor: no voucher may vouch for what they are party to", () => {
  for (const userId of [1, 2]) {
    assertEquals(
      mayVouchFor(MINT, { userId, hasVouchRole: true }),
      false,
      `user ${userId}`,
    );
    assertEquals(
      mayVouchFor(TRANSFER, { userId, hasVouchRole: true }),
      false,
      `user ${userId}`,
    );
  }
});

Deno.test("mayVouchFor: the loser of a negative mint may accept it, role or not", () => {
  const penalty = { ...MINT, delta: -50 };
  assertEquals(mayVouchFor(penalty, { userId: 2, hasVouchRole: false }), true);
});

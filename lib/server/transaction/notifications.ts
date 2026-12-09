import type { PushNotification } from "@lib/common/push.ts";
import { formatMpText } from "@lib/common/mps.ts";
import { reasonText } from "@lib/common/reason.ts";
import { notifyUsers } from "../push/notify.ts";

/** The facts about a transaction its notifications tell */
export type NotifiedTransaction = Pick<
  Transaction,
  | "id"
  | "transaction_type"
  | "delta"
  | "reason"
  | "recipient_user_id"
  | "sender_user_id"
  | "created_by_user_id"
  | "required_vouches"
>;

/**
 * Something that happened to a transaction, as the request that did it saw
 * it: `created` (`active` if approved outright), `vouched` (`approved` if
 * the vouches now suffice, `activated` if this very request won the swap to
 * active and applied the MPs) or `revoked` (`wasActive` if MPs had moved
 * and were reversed).
 */
export type TransactionEvent =
  | {
    type: "created";
    transaction: NotifiedTransaction;
    active: boolean;
    vouchCount: number;
  }
  | {
    type: "vouched";
    transaction: NotifiedTransaction;
    vouchCount: number;
    approved: boolean;
    activated: boolean;
  }
  | {
    type: "revoked";
    transaction: NotifiedTransaction;
    wasActive: boolean;
    revokeReason: string | null;
  };

/** A notification and the user it's for */
export type AddressedNotification = {
  userId: number;
  notification: PushNotification;
};

/** A notification's text and its user, before deduplication */
type Draft = { userId: number; title: string; body: string };

/** Pushes carry text only, so amounts read "MP 50", not the on-screen sign */
const mps = (amount: number) => formatMpText(amount, { locale: "en-US" });
const signedMps = (amount: number) =>
  formatMpText(amount, { signed: true, locale: "en-US" });

/**
 * Each party's change in MPs when `transaction` applies: the recipient's,
 * and for a transfer the sender's opposite one. Recipient first.
 */
const balanceChanges = (
  transaction: NotifiedTransaction,
): Array<{ userId: number; delta: number }> =>
  transaction.transaction_type === "transfer" &&
    transaction.sender_user_id !== null
    ? [
      { userId: transaction.recipient_user_id, delta: transaction.delta },
      { userId: transaction.sender_user_id, delta: -transaction.delta },
    ]
    : [{ userId: transaction.recipient_user_id, delta: transaction.delta }];

/** The drafts for `event`, most important first for each user */
const toDrafts = (
  event: TransactionEvent,
  actorName: string,
  nameOf: (userId: number) => string,
): Draft[] => {
  const { transaction } = event;
  const reason = reasonText(transaction.reason);
  const creatorId = transaction.created_by_user_id;
  const subjectId = transaction.recipient_user_id;
  const subject = subjectId === creatorId ? "yourself" : nameOf(subjectId);
  const isMint = transaction.transaction_type === "mint";
  /** The creator's view of their mint, e.g. "to Alina: +MP 50 for Exercise" */
  const yourMint = `your mint to ${subject}: ${
    signedMps(transaction.delta)
  } for ${reason}`;

  switch (event.type) {
    case "created": {
      if (!event.active) {
        const missing = transaction.required_vouches - event.vouchCount;
        return [{
          userId: subjectId,
          title: "Vouches needed",
          body: `${actorName} minted you ${
            signedMps(transaction.delta)
          } for ${reason}. Round up ${missing} more vouch${
            missing === 1 ? "" : "es"
          }.`,
        }];
      }
      return balanceChanges(transaction).map(({ userId, delta }) => ({
        userId,
        title: signedMps(delta),
        body: !isMint
          ? delta > 0
            ? `${actorName} sent you ${mps(delta)}: ${reason}`
            : `${actorName} took ${mps(-delta)} from you: ${reason}`
          : `${actorName} minted you ${signedMps(delta)}: ${reason}`,
      }));
    }

    case "vouched":
      // Approved, but another request activated it first: that one
      // announces it, lest a "2/2" sharing its tag replace the "approved"
      if (event.approved && !event.activated) return [];
      return event.activated
        ? [
          ...balanceChanges(transaction).map(({ userId, delta }) => ({
            userId,
            title: signedMps(delta),
            body: `Vouched through: ${reason}`,
          })),
          {
            userId: creatorId,
            title: "Mint approved",
            body: `Your mint to ${subject} went through: ${
              signedMps(transaction.delta)
            } for ${reason}`,
          },
        ]
        : [{
          userId: creatorId,
          title: `${event.vouchCount}/${transaction.required_vouches} vouches`,
          body: `${actorName} vouched for ${yourMint}`,
        }];

    case "revoked": {
      const because = event.revokeReason ? `: "${event.revokeReason}"` : "";
      return [
        ...(event.wasActive ? balanceChanges(transaction) : []).map((
          { userId, delta },
        ) => ({
          userId,
          title: signedMps(-delta),
          body: `${actorName} revoked ${reason}${because}`,
        })),
        ...(isMint
          ? [{
            userId: creatorId,
            title: "Mint revoked",
            body: `${actorName} revoked ${yourMint}${because}`,
          }]
          : []),
      ];
    }
  }
};

/**
 * The push notifications `event`, caused by `actorId`, sends. Nobody hears
 * of their own doing, and each user gets at most one notification: what
 * happened to their balance beats news about a mint they created.
 *
 * Every notification opens the subject's page under `origin` and is tagged
 * by transaction, so a newer one about it replaces the last.
 */
export const toTransactionNotifications = (
  event: TransactionEvent,
  actorId: number,
  nameOf: (userId: number) => string,
  origin: string,
): AddressedNotification[] =>
  toDrafts(event, nameOf(actorId), nameOf)
    .filter(({ userId }) => userId !== actorId)
    .filter((draft, index, drafts) =>
      drafts.findIndex(({ userId }) => userId === draft.userId) === index
    )
    .map(({ userId, title, body }) => ({
      userId,
      notification: {
        title,
        body,
        navigate:
          new URL(`/bank/users/${event.transaction.recipient_user_id}`, origin)
            .href,
        tag: `tx-${event.transaction.id}`,
      },
    }));

/**
 * Pushes the notifications of `event`, caused by `actorId`, as of `now`
 * (epoch ms). Names come from one query over everyone involved. Meant for
 * `waitUntil`, and never throws: a failed push must not fail the
 * transaction that triggered it.
 */
export const notifyTransactionEvent = async (
  env: Pick<Env, "DB" | "VAPID_PRIVATE_KEY">,
  event: TransactionEvent,
  actorId: number,
  origin: string,
  now: number,
): Promise<void> => {
  try {
    const { transaction } = event;
    const involved = [
      actorId,
      transaction.recipient_user_id,
      transaction.created_by_user_id,
      ...(transaction.sender_user_id === null
        ? []
        : [transaction.sender_user_id]),
    ];
    const { results } = await env.DB.prepare(
      `SELECT id, first_name FROM users
        WHERE id IN (${involved.map(() => "?").join(", ")})`,
    ).bind(...involved).all<{ id: number; first_name: string }>();
    const names = new Map(
      results.map(({ id, first_name }) => [id, first_name]),
    );

    await Promise.all(
      toTransactionNotifications(
        event,
        actorId,
        (userId) => names.get(userId) ?? "Someone",
        origin,
      ).map(({ userId, notification }) =>
        notifyUsers(env, [userId], notification, {
          ttlSeconds: 24 * 3600,
          urgency: "normal",
          topic: notification.tag,
        }, now)
      ),
    );
  } catch (error) {
    console.error("Couldn't notify about transaction", error);
  }
};

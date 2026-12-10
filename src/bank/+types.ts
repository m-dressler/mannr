import type { TokenPayload } from "@lib/server/token.ts";
import type { JWTPayload } from "jose";

export type BankData = { token: JWTPayload & TokenPayload };

/** What the `/bank` middleware learned letting a request in, for handlers to reuse */
export type Visit = {
  /**
   * The global version of synced data (`bank_meta.version`), read with the
   * viewer's row before anything else the request reads. `null` if the
   * request's streak visit wrote after that read, which moved it on.
   */
  syncVersion: number | null;
  /** MPs the request's streak visit paid out, 0 if none */
  streakReward: number;
};

/** The {@link Visit} the `/bank` middleware hands on, as `data.visit` */
export type VisitData = { visit: Visit };

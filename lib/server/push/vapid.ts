import { decodeBase64Url, encodeBase64Url } from "@std/encoding/base64url";
import { importJWK, SignJWT } from "jose";

/**
 * The application server's VAPID key (RFC 8292): a P-256 private key in JWK
 * form. Its public half is what browsers subscribe with, so rotating it
 * orphans every subscription.
 */
export type VapidKey = {
  kty: "EC";
  crv: "P-256";
  d: string;
  x: string;
  y: string;
};

/** How long a VAPID JWT stays valid; push services refuse more than 24h */
const VAPID_JWT_LIFETIME_SECONDS = 12 * 3600;

/**
 * Parses the `VAPID_PRIVATE_KEY` secret, a {@link VapidKey} as JSON.
 *
 * @throws {Error} if it is anything else
 */
export const parseVapidKey = (json: string): VapidKey => {
  const key: unknown = JSON.parse(json);
  if (
    typeof key !== "object" || key === null ||
    !("kty" in key) || key.kty !== "EC" ||
    !("crv" in key) || key.crv !== "P-256" ||
    !("d" in key) || typeof key.d !== "string" ||
    !("x" in key) || typeof key.x !== "string" ||
    !("y" in key) || typeof key.y !== "string"
  ) {
    throw new Error("VAPID_PRIVATE_KEY must be a P-256 private key as JWK");
  }
  return { kty: key.kty, crv: key.crv, d: key.d, x: key.x, y: key.y };
};

/**
 * The public half of `key` as browsers take it for `applicationServerKey`:
 * the uncompressed curve point, base64url-encoded.
 */
export const vapidPublicKey = (key: VapidKey): string =>
  encodeBase64Url(
    new Uint8Array([
      0x04,
      ...decodeBase64Url(key.x),
      ...decodeBase64Url(key.y),
    ]),
  );

/**
 * The `Authorization` header value that proves to the push service behind
 * `endpoint` that a push comes from the holder of `key`, as of `now`
 * (epoch ms). `subject` is a contact (`mailto:` or `https:`) the push
 * service may reach out to.
 */
export const createVapidAuthorization = async (
  endpoint: string,
  key: VapidKey,
  subject: string,
  now: number,
): Promise<string> => {
  const issuedAt = Math.floor(now / 1000);
  const jwt = await new SignJWT({ sub: subject })
    .setProtectedHeader({ typ: "JWT", alg: "ES256" })
    .setAudience(new URL(endpoint).origin)
    .setExpirationTime(issuedAt + VAPID_JWT_LIFETIME_SECONDS)
    .sign(await importJWK(key, "ES256"));
  return `vapid t=${jwt}, k=${vapidPublicKey(key)}`;
};

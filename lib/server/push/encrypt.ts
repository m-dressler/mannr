import { decodeBase64Url } from "@std/encoding/base64url";

/**
 * The keys a browser hands out with a push subscription, base64url-encoded:
 * its P-256 public key and a 16-byte authentication secret.
 */
export type PushTarget = { p256dh: string; auth: string };

/**
 * The per-message secrets of an encryption: a throwaway P-256 key pair and a
 * 16-byte salt. A real send makes fresh ones with {@link createEphemeral};
 * tests pass fixed ones to compare against known output.
 */
export type Ephemeral = {
  keyPair: CryptoKeyPair;
  salt: Uint8Array<ArrayBuffer>;
};

/**
 * The record size announced in the header. The whole body travels as one
 * record, and push services accept at most 4096 bytes of it.
 */
const RECORD_SIZE = 4096;

/** Bytes the body adds around the plaintext: header, delimiter, GCM tag */
const OVERHEAD_BYTES = 16 + 4 + 1 + 65 + 1 + 16;

/** The largest plaintext {@link encryptPushPayload} fits into one push */
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - OVERHEAD_BYTES;

/** Fresh {@link Ephemeral} secrets for one message */
export const createEphemeral = async (): Promise<Ephemeral> => ({
  keyPair: await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair,
  salt: crypto.getRandomValues(new Uint8Array(16)),
});

/** Bytes as WebCrypto takes them: backed by a plain `ArrayBuffer` */
type Bytes = Uint8Array<ArrayBuffer>;

const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  parts.reduce(
    (offset, part) => (out.set(part, offset), offset + part.length),
    0,
  );
  return out;
};

const ascii = (text: string): Bytes => new TextEncoder().encode(text);

/** HKDF-SHA-256 of `length` bytes (RFC 5869) */
const hkdf = async (
  salt: Bytes,
  ikm: Bytes,
  info: Bytes,
  length: number,
): Promise<Bytes> =>
  new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]),
      length * 8,
    ),
  );

/**
 * Encrypts `plaintext` for one push subscription as the body of a push
 * request, per RFC 8291 (Message Encryption for Web Push) using the
 * `aes128gcm` content encoding of RFC 8188, in a single record.
 *
 * @throws {RangeError} if `plaintext` exceeds {@link MAX_PLAINTEXT_BYTES}
 */
export const encryptPushPayload = async (
  plaintext: Uint8Array,
  target: PushTarget,
  { keyPair, salt }: Ephemeral,
): Promise<Bytes> => {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    throw new RangeError(
      `Push payload of ${plaintext.length} bytes exceeds ${MAX_PLAINTEXT_BYTES}`,
    );
  }

  const uaPublic = decodeBase64Url(target.p256dh);
  const authSecret = decodeBase64Url(target.auth);
  const asPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey),
  );

  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "ECDH",
        public: await crypto.subtle.importKey(
          "raw",
          uaPublic,
          { name: "ECDH", namedCurve: "P-256" },
          false,
          [],
        ),
      },
      keyPair.privateKey,
      256,
    ),
  );

  // RFC 8291 §3.3: mix the subscription's auth secret into the shared secret
  const ikm = await hkdf(
    authSecret,
    ecdhSecret,
    concat(ascii("WebPush: info\0"), uaPublic, asPublic),
    32,
  );
  // RFC 8188 §2.2–2.3: key and nonce for the (only) record
  const cek = await hkdf(salt, ikm, ascii("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, ascii("Content-Encoding: nonce\0"), 12);

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]),
      // 0x02 marks the last record, which this one always is
      concat(plaintext, new Uint8Array([2])),
    ),
  );

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE);

  return concat(
    salt,
    recordSize,
    new Uint8Array([asPublic.length]),
    asPublic,
    ciphertext,
  );
};

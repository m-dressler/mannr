/// <reference lib="deno.ns" />
import { assertEquals, assertRejects } from "@std/assert";
import { decodeBase64Url, encodeBase64Url } from "@std/encoding/base64url";
import { encryptPushPayload, MAX_PLAINTEXT_BYTES } from "./encrypt.ts";

/** The example of RFC 8291 §5, with the values of its Appendix A */
const RFC_8291 = {
  plaintext: "When I grow up, I want to be a watermelon",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  receiverPublicKey:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  senderPublicKey:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** The RFC's sender key pair, which a real send generates afresh each time */
const importSenderKeys = async (): Promise<CryptoKeyPair> => {
  const publicRaw = decodeBase64Url(RFC_8291.senderPublicKey);
  const jwk = {
    kty: "EC",
    crv: "P-256",
    d: RFC_8291.senderPrivateKey,
    x: encodeBase64Url(publicRaw.slice(1, 33)),
    y: encodeBase64Url(publicRaw.slice(33, 65)),
  };
  return {
    privateKey: await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    ),
    publicKey: await crypto.subtle.importKey(
      "raw",
      publicRaw,
      { name: "ECDH", namedCurve: "P-256" },
      true,
      [],
    ),
  };
};

const TARGET = {
  p256dh: RFC_8291.receiverPublicKey,
  auth: RFC_8291.authSecret,
};

Deno.test("encryptPushPayload: produces the body of the RFC 8291 example", async () => {
  const body = await encryptPushPayload(
    new TextEncoder().encode(RFC_8291.plaintext),
    TARGET,
    {
      keyPair: await importSenderKeys(),
      salt: decodeBase64Url(RFC_8291.salt),
    },
  );

  assertEquals(encodeBase64Url(body), RFC_8291.body);
});

Deno.test("encryptPushPayload: refuses a payload too big for one push", async () => {
  await assertRejects(
    async () =>
      encryptPushPayload(new Uint8Array(MAX_PLAINTEXT_BYTES + 1), TARGET, {
        keyPair: await importSenderKeys(),
        salt: decodeBase64Url(RFC_8291.salt),
      }),
    RangeError,
  );
});

Deno.test("encryptPushPayload: a payload of the maximum size fits in 4096 bytes", async () => {
  const body = await encryptPushPayload(
    new Uint8Array(MAX_PLAINTEXT_BYTES),
    TARGET,
    {
      keyPair: await importSenderKeys(),
      salt: decodeBase64Url(RFC_8291.salt),
    },
  );

  assertEquals(body.length, 4096);
});

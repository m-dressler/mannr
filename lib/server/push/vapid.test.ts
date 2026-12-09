/// <reference lib="deno.ns" />
import { assertEquals, assertThrows } from "@std/assert";
import { importJWK, jwtVerify } from "jose";
import {
  createVapidAuthorization,
  parseVapidKey,
  type VapidKey,
  vapidPublicKey,
} from "./vapid.ts";

/** RFC 8291's example sender key, reused as a fixed P-256 key */
const JWK: VapidKey = {
  kty: "EC",
  crv: "P-256",
  d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  x: "_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA",
  y: "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
};
const PUBLIC_KEY =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
/** A fixed instant, epoch ms */
const NOW = Date.UTC(2026, 11, 9, 12);
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc:def";
const SUBJECT = "mailto:no-reply@mannr.org";

Deno.test("parseVapidKey: accepts a P-256 private key in JWK form", () => {
  assertEquals(parseVapidKey(JSON.stringify(JWK)), JWK);
});

Deno.test("parseVapidKey: refuses anything but a P-256 private JWK", () => {
  assertThrows(() => parseVapidKey("not json"));
  assertThrows(() => parseVapidKey(JSON.stringify({ ...JWK, crv: "P-384" })));
  assertThrows(() => parseVapidKey(JSON.stringify({ ...JWK, d: undefined })));
});

Deno.test("vapidPublicKey: is the uncompressed public point, base64url", () => {
  assertEquals(vapidPublicKey(JWK), PUBLIC_KEY);
});

Deno.test("createVapidAuthorization: names the public key the browser subscribed with", async () => {
  const header = await createVapidAuthorization(ENDPOINT, JWK, SUBJECT, NOW);
  assertEquals(header.match(/, k=(.+)$/)?.[1], PUBLIC_KEY);
});

Deno.test("createVapidAuthorization: signs a JWT for the push service's origin", async () => {
  const header = await createVapidAuthorization(ENDPOINT, JWK, SUBJECT, NOW);
  const [, jwt] = header.match(/^vapid t=([^,]+),/) ?? [];

  const { payload, protectedHeader } = await jwtVerify(
    jwt,
    await importJWK(
      { kty: JWK.kty, crv: JWK.crv, x: JWK.x, y: JWK.y },
      "ES256",
    ),
    { currentDate: new Date(NOW) },
  );

  assertEquals(protectedHeader.alg, "ES256");
  assertEquals(payload, {
    aud: "https://fcm.googleapis.com",
    sub: SUBJECT,
    exp: NOW / 1000 + 12 * 3600,
  });
});

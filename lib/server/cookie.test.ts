/// <reference lib="deno.ns" />
import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  createSessionCookie,
  createViewerCookie,
  parseCookie,
} from "./cookie.ts";

Deno.test("createSessionCookie: is sent on the navigation that follows a magic link", () => {
  // `Strict` is withheld for the redirect after a link opened from a mail
  // client, which drops a freshly logged-in user back on the login page.
  assertStringIncludes(
    createSessionCookie("jwt", { maxAge: 60, hostname: "mannr.org" }),
    "SameSite=Lax",
  );
});

Deno.test("createSessionCookie: is unreadable by scripts and HTTPS-only", () => {
  const cookie = createSessionCookie("jwt", {
    maxAge: 60,
    hostname: "mannr.org",
  });

  assertStringIncludes(cookie, "; HttpOnly");
  assertStringIncludes(cookie, "; Secure");
});

Deno.test("createSessionCookie: carries the value, lifetime and site-wide scope", () => {
  assertEquals(
    createSessionCookie("jwt", { maxAge: 60, hostname: "mannr.org" }),
    "session=jwt; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=60; Domain=mannr.org",
  );
});

Deno.test("createSessionCookie: is host-only on localhost", () => {
  assertEquals(
    createSessionCookie("jwt", { maxAge: 60, hostname: "localhost" }).includes(
      "Domain=",
    ),
    false,
  );
});

Deno.test("createSessionCookie: an empty value with no lifetime clears the session", () => {
  // Must match the attributes the cookie was set with, or browsers keep it
  assertEquals(
    createSessionCookie("", { maxAge: 0, hostname: "mannr.org" }),
    "session=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0; Domain=mannr.org",
  );
});

Deno.test("createViewerCookie: is readable by scripts, HTTPS-only and site-wide", () => {
  assertEquals(
    createViewerCookie("2.3", { maxAge: 60, hostname: "mannr.org" }),
    "bank_viewer=2.3; Secure; Path=/; SameSite=Lax; Max-Age=60; Domain=mannr.org",
  );
});

Deno.test("createViewerCookie: is host-only on localhost, like the session", () => {
  assertEquals(
    createViewerCookie("2.3", { maxAge: 60, hostname: "localhost" }),
    "bank_viewer=2.3; Secure; Path=/; SameSite=Lax; Max-Age=60",
  );
});

Deno.test("parseCookie: reads each cookie's name and value", () => {
  assertEquals(parseCookie("session=jwt; bank_viewer=2.3"), {
    session: "jwt",
    bank_viewer: "2.3",
  });
});

Deno.test("parseCookie: skips a part without a value instead of throwing", () => {
  // Any such cookie on .mannr.org would otherwise fail every /bank request
  assertEquals(parseCookie("flag; session=jwt"), { session: "jwt" });
});

Deno.test("parseCookie: a value keeps every '=' after the first", () => {
  assertEquals(parseCookie("data=a=b==; session=jwt"), {
    data: "a=b==",
    session: "jwt",
  });
});

Deno.test("parseCookie: a value that isn't valid percent-encoding is kept raw", () => {
  assertEquals(parseCookie("broken=%E0%A4%A; session=jwt"), {
    broken: "%E0%A4%A",
    session: "jwt",
  });
});

Deno.test("parseCookie: percent-encoded values are decoded", () => {
  assertEquals(parseCookie("name=J%C3%BCrgen"), { name: "Jürgen" });
});

/// <reference lib="deno.ns" />
import { assertEquals, assertThrows } from "@std/assert";
import { STATIC_SHELLS, toRedirects, toRoutesJson } from "./routes.ts";

/** A rule set like the site's: an API prefix and one exact route */
const RULES = ["/api/*", "/logout"];
/** A shell like the site's user page */
const SHELLS = { "/users/[userId]": "/user/" };

Deno.test("toRoutesJson: includes the rules, excludes nothing", () => {
  assertEquals(
    toRoutesJson(["/api/sync", "/api/users/[userId]/ban", "/logout"], {
      rules: RULES,
      shells: SHELLS,
    }),
    { version: 1, include: RULES, exclude: [] },
  );
});

Deno.test("toRoutesJson: a Function outside the rules fails the build, naming it", () => {
  assertThrows(
    () =>
      toRoutesJson(["/api/sync", "/users/[userId]/ban"], {
        rules: RULES,
        shells: SHELLS,
      }),
    Error,
    "/users/[userId]/ban",
  );
});

Deno.test("toRoutesJson: a rule covers a parameter only through a wildcard", () => {
  // `/logout` is no rule for `/logout/[device]`, which serves deeper paths
  assertThrows(
    () => toRoutesJson(["/logout/[device]"], { rules: RULES, shells: {} }),
    Error,
    "/logout/[device]",
  );
  assertEquals(
    toRoutesJson(["/a/[id]/b"], { rules: ["/a/*/b"], shells: {} }).include,
    ["/a/*/b"],
  );
});

Deno.test("toRoutesJson: a static shell's Function is allowed, and stays out", () => {
  const { include } = toRoutesJson(["/api/sync", "/users/[userId]"], {
    rules: RULES,
    shells: SHELLS,
  });

  assertEquals(include, RULES);
});

Deno.test("toRoutesJson: a static shell's Function a rule includes fails the build", () => {
  // It would run in production, where `_redirects` can't reach it
  assertThrows(
    () =>
      toRoutesJson(["/users/[userId]"], {
        rules: ["/users/*"],
        shells: SHELLS,
      }),
    Error,
    "/users/[userId]",
  );
});

Deno.test("toRoutesJson: Cloudflare's limits on rules fail the build", () => {
  const route = (i: number) => `/r${i}`;
  const many = Array.from({ length: 101 }, (_, i) => route(i));

  assertThrows(
    () => toRoutesJson([], { rules: [], shells: {} }),
    Error,
    "at least one",
  );
  assertThrows(
    () => toRoutesJson(many, { rules: many, shells: {} }),
    Error,
    "100 rules",
  );
  const long = "/" + "a".repeat(100);
  assertThrows(
    () => toRoutesJson([long], { rules: [long], shells: {} }),
    Error,
    "100 characters",
  );
  assertThrows(
    () => toRoutesJson([], { rules: ["api/*"], shells: {} }),
    Error,
    "start with /",
  );
});

Deno.test("toRedirects: rewrites a shell's route, with and without trailing slash", () => {
  assertEquals(
    toRedirects(SHELLS),
    "/users/:userId /user/ 200\n/users/:userId/ /user/ 200\n",
  );
});

/**
 * The site's Function routes as cf-page finds them, sorted: the directory of
 * each `+fn.ts` under `src`, or under `dir` within it
 */
const siteFunctionRoutes = async (dir = ""): Promise<string[]> => {
  const src = new URL("../../src", import.meta.url).pathname;
  const routes: string[] = [];
  for await (const entry of Deno.readDir(src + dir)) {
    if (entry.isDirectory) {
      routes.push(...await siteFunctionRoutes(`${dir}/${entry.name}`));
    } else if (entry.name === "+fn.ts") routes.push(dir);
  }
  return routes.sort();
};

Deno.test("site: every Function answers where its callers call it", async () => {
  assertEquals(await siteFunctionRoutes(), [
    "/bank/api/invite",
    "/bank/api/push",
    "/bank/api/sync",
    "/bank/api/transactions/[transactionId]/revoke",
    "/bank/api/transactions/[transactionId]/vouch",
    "/bank/api/users/[userId]/ban",
    "/bank/api/users/[userId]/transactions",
    "/bank/api/users/[userId]/unban",
    "/bank/login",
    "/bank/login/token",
    "/bank/logout",
    "/bank/users/[userId]",
  ]);
});

Deno.test("site: Functions run for the API, logging in and out only", async () => {
  assertEquals(toRoutesJson(await siteFunctionRoutes()), {
    version: 1,
    include: ["/bank/api/*", "/bank/login", "/bank/login/*", "/bank/logout"],
    exclude: [],
  });
});

Deno.test("site: user pages are rewritten to the static user page", () => {
  assertEquals(
    toRedirects(STATIC_SHELLS),
    "/bank/users/:userId /bank/user/ 200\n" +
      "/bank/users/:userId/ /bank/user/ 200\n",
  );
});

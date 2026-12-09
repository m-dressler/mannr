/// <reference lib="deno.ns" />
/// <reference path="../types.d.ts" />
import { assertEquals } from "@std/assert";
import { onRequestGet as userPage } from "./users/[userId]/+fn.ts";

const ORIGIN = "https://mannr.org";
/** The static user page, as the asset server would answer it */
const SHELL = "<h1 id=name></h1>";

/**
 * Asks the user-page route for `path` as cf-page's dev server would, with
 * every binding but `ASSETS` failing when touched. Yields the response and
 * the asset URLs fetched.
 */
const visit = async (path: string) => {
  const fetched: string[] = [];
  const untouchable = new Proxy({}, {
    get: () => {
      throw new Error("No binding but ASSETS expected");
    },
  });
  const response = await userPage({
    request: new Request(`${ORIGIN}${path}`) as Request<
      unknown,
      IncomingRequestCfProperties
    >,
    env: {
      DB: untouchable as D1Database,
      KV: untouchable as KVNamespace,
      APP_SECRET: "",
      RESEND_API_KEY: "",
      VAPID_PRIVATE_KEY: "",
      ASSETS: {
        fetch: (url: string | URL | Request) => {
          fetched.push(String(url));
          return Promise.resolve(
            new Response(SHELL, { headers: { "Content-Type": "text/html" } }),
          );
        },
      },
    },
    data: {},
    params: { userId: "5" },
    next: () => Promise.resolve(new Response("next", { status: 404 })),
    functionPath: "",
    waitUntil: () => {},
    passThroughOnException: () => {},
  });
  return { response, fetched };
};

Deno.test("user page: any user's path is answered with the static shell, read from no database", async () => {
  for (const path of ["/bank/users/5", "/bank/users/5/"]) {
    const { response, fetched } = await visit(path);

    assertEquals(response.status, 200, path);
    assertEquals(await response.text(), SHELL, path);
    assertEquals(response.headers.get("Content-Type"), "text/html", path);
    assertEquals(fetched, [`${ORIGIN}/bank/user/`], path);
  }
});

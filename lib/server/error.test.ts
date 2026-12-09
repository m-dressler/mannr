/// <reference lib="deno.ns" />
import { assertEquals } from "@std/assert";
import {
  ApiError,
  createErrorResponse,
  createSuccessResponse,
  forwardErrors,
} from "./error.ts";

Deno.test("createSuccessResponse: answers JSON with the toast, whatever the request accepts", async () => {
  const response = createSuccessResponse({ userId: 3 }, "user_banned");

  assertEquals(response.status, 200);
  assertEquals(await response.json(), { userId: 3 });
  assertEquals(response.headers.get("X-Toast"), "user_banned");
  assertEquals(response.headers.get("Location"), null);
});

Deno.test("createErrorResponse: answers an API error's status in JSON, with its toast", async () => {
  const response = createErrorResponse(
    new ApiError("User not found", 404, "user_not_found"),
  );

  assertEquals(response.status, 404);
  assertEquals(await response.json(), { message: "User not found" });
  assertEquals(response.headers.get("X-Toast"), "user_not_found");
});

Deno.test("createErrorResponse: answers any other error 500, without a toast", async () => {
  const response = createErrorResponse(new Error("boom"));

  assertEquals(response.status, 500);
  assertEquals(await response.json(), { message: "boom" });
  assertEquals(response.headers.get("X-Toast"), null);
});

Deno.test("forwardErrors: a form posted without scripts gets JSON, not a redirect to the API", async () => {
  // e.g. a form submitted before its script loaded: no `Accept` header
  const handler = forwardErrors(() => {
    throw new ApiError("Cannot ban yourself", 400, "ban_self");
  });

  const response = await handler({
    request: new Request("https://mannr.org/bank/api/users/1/ban", {
      method: "POST",
    }) as Request<unknown, IncomingRequestCfProperties>,
    env: { ASSETS: { fetch } },
    data: {},
    params: {},
    next: () => Promise.resolve(new Response("next")),
    functionPath: "",
    waitUntil: () => {},
    passThroughOnException: () => {},
  });

  assertEquals(response.status, 400);
  assertEquals(response.headers.get("Location"), null);
  assertEquals(await response.json(), { message: "Cannot ban yourself" });
});

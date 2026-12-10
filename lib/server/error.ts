/**
 * Custom error class for API errors with HTTP status codes
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public status: number = 400,
    public toastKey?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The JSON answer to `error`: an {@link ApiError}'s status and message,
 * with its toast key as `X-Toast` for the page to show; `500` for any
 * other error. Always JSON, whatever the request accepts: every caller is
 * under `/bank/api/`, where redirecting back to the request's URL (the old
 * post/redirect/get for forms without scripts) would land on the API.
 *
 * Note: Error toast keys must be defined in the page's language file with data-type="error"
 */
export const createErrorResponse = (error: ApiError | Error): Response => {
  const status = error instanceof ApiError ? error.status : 500;
  const toastKey = error instanceof ApiError ? error.toastKey : undefined;
  const headers = toastKey ? { "X-Toast": toastKey } : undefined;
  return Response.json({ message: error.message }, { status, headers });
};

/**
 * The JSON answer carrying `data`, with `toastKey`, if any, as `X-Toast`
 * for the page to show. Always JSON, as {@link createErrorResponse} is.
 */
export const createSuccessResponse = (
  data?: Record<string, unknown>,
  toastKey?: string,
): Response => {
  const headers = toastKey ? { "X-Toast": toastKey } : undefined;
  return Response.json(data, { headers });
};

/**
 * Higher-order function that wraps a PagesFunction handler to automatically
 * catch and handle errors using createErrorResponse
 *
 * @example
 * export const onRequestPost = forwardErrors(async (ctx) => {
 *   // Your handler code that can throw ApiError
 *   throw new ApiError("Not found", 404, "not_found");
 * });
 */
export const forwardErrors = <
  Env = unknown,
  Params extends string = string,
  Data extends Record<string, unknown> = Record<string, unknown>,
>(
  fn: PagesFunction<Env, Params, Data>,
): PagesFunction<Env, Params, Data> => {
  return async (context) => {
    try {
      return await fn(context);
    } catch (error) {
      return createErrorResponse(error as Error);
    }
  };
};

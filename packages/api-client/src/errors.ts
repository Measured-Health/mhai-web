/** A refused or failed call to the app's own API proxy: its status and problem `code` only. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

const ID = /^[A-Za-z0-9_-]{1,128}$/;
// Printable ASCII only, so no control or bidi character can change how an
// address reads.
const EMAIL =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const PEOPLE_MAX = 20;

const checked = (raw: unknown, ok: (s: string) => boolean): string[] =>
  Array.isArray(raw)
    ? raw
        .filter((v): v is string => typeof v === "string" && ok(v))
        .slice(0, PEOPLE_MAX)
    : [];

/**
 * 422 `not_eligible` (staff `ids`) or `not_eligible_platform` (platform
 * admin `emails`): who can't be covered by a clearance letter. Only opaque
 * ids and well-formed addresses are kept, at most 20 of each.
 */
export class NotEligibleError extends ApiError {
  readonly ids: readonly string[];
  readonly emails: readonly string[];
  constructor(
    code: "not_eligible" | "not_eligible_platform",
    people: { ids?: unknown; emails?: unknown },
  ) {
    super(422, code);
    this.name = "NotEligibleError";
    // Staff ids for `not_eligible`, emails for `not_eligible_platform`.
    this.ids =
      code === "not_eligible" ? checked(people.ids, (s) => ID.test(s)) : [];
    this.emails =
      code === "not_eligible_platform"
        ? checked(people.emails, (s) => s.length <= 254 && EMAIL.test(s))
        : [];
  }
}

/**
 * 429 `rate_limited` with the time a slot frees (core 1.53.0: a follow-up
 * past the clinician's questions an hour; the BFF passes `Retry-After` on
 * as `retry_after`, 1 to 3600 seconds). `at` is when, in epoch ms, or null
 * when core didn't say.
 */
export class RateLimitedError extends ApiError {
  readonly at: number | null;
  constructor(retryAfter: unknown, now = Date.now()) {
    super(429, "rate_limited");
    this.name = "RateLimitedError";
    this.at =
      typeof retryAfter === "number" &&
      Number.isInteger(retryAfter) &&
      retryAfter >= 1 &&
      retryAfter <= 3600
        ? now + retryAfter * 1000
        : null;
  }
}

export const isRateLimited = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 429;

/** The refusal for a non-2xx reply: its code, plus the people for `not_eligible*`. */
export function refusal(
  status: number,
  data: Record<string, unknown> | null,
): ApiError {
  const code = typeof data?.code === "string" ? data.code : "error";
  if (
    status === 422 &&
    (code === "not_eligible" || code === "not_eligible_platform")
  )
    return new NotEligibleError(code, data ?? {});
  if (status === 429 && code === "rate_limited")
    return new RateLimitedError(data?.retry_after);
  return new ApiError(status, code);
}

import { describe, expect, it } from "vitest";
import { ApiError, isRateLimited, RateLimitedError, refusal } from "./errors";

describe("refusal: 429 rate_limited", () => {
  it("keeps when to try again, from retry_after (1 to 3600 whole seconds)", () => {
    const before = Date.now();
    const e = refusal(429, { code: "rate_limited", retry_after: 600 });
    expect(e).toBeInstanceOf(RateLimitedError);
    expect(e.status).toBe(429);
    expect(e.code).toBe("rate_limited");
    const at = (e as RateLimitedError).at!;
    expect(at).toBeGreaterThanOrEqual(before + 600_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 600_000);
  });
  it.each([undefined, null, 0, 3601, 12.5, "600", -5])(
    "retry_after %j: no time",
    (v) => {
      const e = refusal(429, { code: "rate_limited", retry_after: v });
      expect(e).toBeInstanceOf(RateLimitedError);
      expect((e as RateLimitedError).at).toBeNull();
    },
  );
  it("another 429 code stays a plain refusal, still a limit", () => {
    const e = refusal(429, { code: "mfa_locked" });
    expect(e).not.toBeInstanceOf(RateLimitedError);
    expect(isRateLimited(e)).toBe(true);
    expect(isRateLimited(new ApiError(503, "unavailable"))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { returnPath } from "./return-path";

describe("returnPath", () => {
  it("allows this app's own pages", () => {
    for (const p of ["/", "/c/q_123-abc", "/notifications", "/admin/staff"])
      expect(returnPath(p)).toBe(p);
  });

  it("refuses anything that could leave the app or carry data", () => {
    for (const p of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/c/../admin",
      "/c/a/b",
      "/?prefill=abc",
      "/c/abc#x",
      "/sign-in",
      "/sign-out",
      "/welcome",
      "/print/abc",
      "/api/v1/me/draft",
      "/unknown",
      "",
      42,
      null,
      "/c/" + "a".repeat(100),
    ])
      expect(returnPath(p)).toBeNull();
  });
});

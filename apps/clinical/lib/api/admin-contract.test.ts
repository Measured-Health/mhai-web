import { describe, expect, it } from "vitest";
import { DEMO_EMAILS } from "@/lib/auth/mock";
import { mockAdminAs } from "@/tests/admin";
import { needsStepUp, raisesInteractive } from "./admin-contract";

// Which settings edits need the admin's step-up code, as core decides it
// (core 1.51.0): loosening sign-in, or raising an interactive limit.
describe("needsStepUp", () => {
  it("a higher interactive limit needs the code; a lower or equal one doesn't", async () => {
    const s = await mockAdminAs(DEMO_EMAILS.director).getSettings();
    const v = s.version;
    expect(raisesInteractive(s, { interactive_follow_ups: 3 })).toBe(false);
    expect(raisesInteractive(s, { interactive_follow_ups: 5 })).toBe(false);
    expect(raisesInteractive(s, { interactive_open_hours: 24 })).toBe(true);
    // One raised among lowered ones is still a raise.
    expect(
      needsStepUp(s, {
        version: v,
        interactive_follow_ups: 1,
        interactive_clarify_items: 1,
        interactive_turns_per_hour: 60,
      }),
    ).toBe(true);
    expect(
      needsStepUp(s, {
        version: v,
        interactive_follow_ups: 1,
        interactive_clarify_rounds: 0,
      }),
    ).toBe(false);
    // Sign-in loosening still counts.
    expect(needsStepUp(s, { version: v, idle_timeout_minutes: 120 })).toBe(
      true,
    );
    // An older core (no interactive part): nothing to raise.
    expect(
      raisesInteractive(
        { interactive: undefined },
        { interactive_follow_ups: 10 },
      ),
    ).toBe(false);
  });
});

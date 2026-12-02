import { describe, expect, it } from "vitest";
import { DEMO_EMAILS } from "@/lib/auth/mock";
import { mockAdminAs } from "@/tests/admin";
import type { HospitalSettingsOut } from "./admin-contract";
import {
  effectiveLimits,
  effectivePosition,
  SETTINGS_SCHEMA,
} from "./admin-schema";

// The hospital settings reader, core 1.51.0's `interactive` part: strict
// and failing closed on its own ("status unavailable", `null`), all-or-none
// against an older core, and never taking the rest of Settings down.

const sample = () => mockAdminAs(DEMO_EMAILS.director).getSettings();
/** Whether the interactive part was read (the rest always must be). */
const reads = (v: unknown) => {
  const r = SETTINGS_SCHEMA.safeParse(v);
  if (!r.success) throw new Error("the rest of Settings didn't read");
  return r.data.interactive != null;
};
type Ic = NonNullable<HospitalSettingsOut["interactive"]>;
const withIc = (s: HospitalSettingsOut, ic: Partial<Ic>) => ({
  ...s,
  interactive: { ...s.interactive!, ...ic },
});

describe("SETTINGS_SCHEMA: interactive consultations", () => {
  it("reads core 1.51.0's settings, and an older core's without any of it", async () => {
    const s = await sample();
    expect(reads(s)).toBe(true);
    expect(SETTINGS_SCHEMA.parse(s)).toEqual(s);
    const { interactive: _ic, ...older } = s;
    void _ic;
    const limits = {
      review_overdue_hours: s.limits.review_overdue_hours,
      idle_timeout_minutes: s.limits.idle_timeout_minutes,
    };
    const read = SETTINGS_SCHEMA.parse({ ...older, limits });
    // An older core: no section at all (not "unavailable").
    expect(read.interactive).toBeUndefined();
    expect(read).toEqual({ ...older, limits });
  });

  it("still refuses the rest of Settings when it doesn't match", async () => {
    const s = await sample();
    expect(SETTINGS_SCHEMA.safeParse({ ...s, extra: 1 }).success).toBe(false);
    expect(
      SETTINGS_SCHEMA.safeParse({
        ...s,
        limits: { ...s.limits, other_list: [1] },
      }).success,
    ).toBe(false);
  });

  it("refuses half of it: choices without the setting, or the setting without choices", async () => {
    const s = await sample();
    const { interactive: _ic, ...noIc } = s;
    void _ic;
    expect(reads(noIc)).toBe(false);
    const limits = {
      review_overdue_hours: s.limits.review_overdue_hours,
      idle_timeout_minutes: s.limits.idle_timeout_minutes,
    };
    expect(reads({ ...s, limits })).toBe(false);
    const { interactive_turns_per_hour: _t, ...four } = s.limits;
    void _t;
    expect(reads({ ...s, limits: four })).toBe(false);
  });

  it("refuses an extra key, an unknown position or a fractional limit", async () => {
    const s = await sample();
    expect(reads(withIc(s, { extra: true } as never))).toBe(false);
    expect(reads(withIc(s, { position: "on" } as never))).toBe(false);
    expect(
      reads(
        withIc(s, { limits: { ...s.interactive!.limits, open_hours: 1.5 } }),
      ),
    ).toBe(false);
    expect(
      reads(
        withIc(s, {
          ceilings: { ...s.interactive!.ceilings, extra: 1 } as never,
        }),
      ),
    ).toBe(false);
  });

  it("refuses parts that disagree", async () => {
    const s = await sample();
    const ic = s.interactive!;
    // On while a cloud route caps it.
    expect(reads(withIc(s, { cloud_route: true }))).toBe(false);
    expect(
      reads(withIc(s, { cloud_route: true, effective_position: "shadow" })),
    ).toBe(true);
    // Available while off.
    expect(
      reads(withIc(s, { position: "off", effective_position: "off" })),
    ).toBe(false);
    expect(
      reads(
        withIc(s, {
          position: "off",
          effective_position: "off",
          available: false,
        }),
      ),
    ).toBe(true);
    // A limit in force above its ceiling.
    expect(
      reads(withIc(s, { effective: { ...ic.effective, follow_ups: 10 } })),
    ).toBe(false);
    // A saved choice that isn't one of the choices, or a ceiling that isn't.
    expect(
      reads(
        withIc(s, {
          limits: { ...ic.limits, open_hours: 7 },
          effective: { ...ic.effective, open_hours: 7 },
        }),
      ),
    ).toBe(false);
    expect(
      reads(withIc(s, { ceilings: { ...ic.ceilings, follow_ups: 4 } })),
    ).toBe(false);
  });
});

describe("effective values", () => {
  it("caps a position above shadow on a cloud route", () => {
    expect(effectivePosition("clarify_and_follow_ups", true)).toBe("shadow");
    expect(effectivePosition("clarify", true)).toBe("shadow");
    expect(effectivePosition("shadow", true)).toBe("shadow");
    expect(effectivePosition("off", true)).toBe("off");
    expect(effectivePosition("clarify", false)).toBe("clarify");
  });

  it("takes the lower of the choice and the ceiling", () => {
    const l = {
      follow_ups: 10,
      clarify_rounds: 2,
      clarify_items: 3,
      open_hours: 12,
      turns_per_hour: 30,
    };
    expect(
      effectiveLimits(l, {
        follow_ups: 3,
        clarify_rounds: null,
        clarify_items: 3,
        open_hours: 24,
        turns_per_hour: null,
      }),
    ).toEqual({ ...l, follow_ups: 3 });
  });
});

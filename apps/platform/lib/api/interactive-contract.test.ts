import { describe, expect, it } from "vitest";
import { ApiError } from "@mhai/api-client/errors";
import {
  raises,
  readHospitalInteractive,
  type HospitalInteractive,
} from "./interactive-contract";
import { NO_CEILINGS, sampleInteractive } from "./interactive-fixtures";

const ID = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const GOOD = sampleInteractive(ID, {
  ceilings: { ...NO_CEILINGS, follow_ups: 3 },
  settings_version: 4,
});
const refused = (v: unknown, id = ID) => {
  try {
    readHospitalInteractive(v, id);
  } catch (e) {
    return e instanceof ApiError ? `${e.status} ${e.code}` : "other";
  }
  return "read";
};
const over = (o: Partial<HospitalInteractive> & Record<string, unknown>) => ({
  ...GOOD,
  ...o,
});

describe("readHospitalInteractive (core 1.51.0)", () => {
  it("reads core's reply, a cloud-capped one and one with no settings yet", () => {
    expect(readHospitalInteractive(GOOD, ID)).toEqual(GOOD);
    expect(GOOD.effective.follow_ups).toBe(3);
    const cloud = sampleInteractive(ID, { cloud_route: true });
    expect(cloud.effective_position).toBe("shadow");
    expect(refused(cloud)).toBe("read");
    const fresh = sampleInteractive(ID, { limits: null });
    expect(fresh.settings_version).toBeNull();
    expect(refused(fresh)).toBe("read");
  });

  it("refuses another hospital's reply", () => {
    expect(refused(GOOD, "h_other")).toBe("502 bad_gateway");
  });

  it("refuses an extra or missing key, or an unknown position", () => {
    expect(refused(over({ extra: 1 }))).toBe("502 bad_gateway");
    const { choices: _c, ...noChoices } = GOOD;
    void _c;
    expect(refused(noChoices)).toBe("502 bad_gateway");
    expect(refused(over({ position: "on" as never }))).toBe("502 bad_gateway");
    expect(
      refused(over({ limits: { ...GOOD.limits!, extra: 1 } as never })),
    ).toBe("502 bad_gateway");
  });

  it("refuses parts that disagree", () => {
    // On in force while the route is cloud.
    expect(refused(over({ cloud_route: true }))).toBe("502 bad_gateway");
    // Available while off.
    expect(refused(over({ position: "off", effective_position: "off" }))).toBe(
      "502 bad_gateway",
    );
    // A version without settings, or settings without one.
    expect(refused(over({ settings_version: null }))).toBe("502 bad_gateway");
    expect(refused(over({ limits: null }))).toBe("502 bad_gateway");
    // A limit in force above its ceiling.
    expect(
      refused(over({ effective: { ...GOOD.effective, follow_ups: 5 } })),
    ).toBe("502 bad_gateway");
    // A value or ceiling that isn't one of the choices.
    expect(
      refused(
        over({
          limits: { ...GOOD.limits!, open_hours: 7 },
          effective: { ...GOOD.effective, open_hours: 7 },
        }),
      ),
    ).toBe("502 bad_gateway");
    expect(
      refused(over({ ceilings: { ...GOOD.ceilings, clarify_items: 9 } })),
    ).toBe("502 bad_gateway");
  });
});

describe("raises: whether a change needs the code", () => {
  it("a higher position, limit or ceiling, or a removed ceiling, is a raise", () => {
    const off = sampleInteractive(ID, { position: "shadow" });
    expect(raises(off, { position: "clarify" })).toBe(true);
    expect(raises(GOOD, { limits: { turns_per_hour: 60 } })).toBe(true);
    expect(raises(GOOD, { ceilings: { follow_ups: 5 } })).toBe(true);
    expect(raises(GOOD, { ceilings: { follow_ups: null } })).toBe(true);
  });

  it("lowering, or setting what is already there, isn't", () => {
    expect(raises(GOOD, { position: "off" })).toBe(false);
    expect(raises(GOOD, { position: "clarify_and_follow_ups" })).toBe(false);
    expect(raises(GOOD, { limits: { follow_ups: 1, open_hours: 4 } })).toBe(
      false,
    );
    expect(raises(GOOD, { ceilings: { follow_ups: 1, open_hours: 4 } })).toBe(
      false,
    );
    expect(raises(GOOD, { ceilings: { open_hours: null } })).toBe(false);
  });

  it("with no settings yet, compares limits with the defaults", () => {
    const fresh = sampleInteractive(ID, { limits: null });
    expect(raises(fresh, { limits: { follow_ups: 10 } })).toBe(true);
    expect(raises(fresh, { limits: { follow_ups: 3 } })).toBe(false);
  });
});

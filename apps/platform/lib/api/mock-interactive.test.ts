import { describe, expect, it } from "vitest";
import { ApiError } from "@mhai/api-client/errors";
import { TEAM_EMAILS } from "./fixtures";
import { readHospitalInteractive } from "./interactive-contract";
import { createMockPlatform } from "./mock";
import { MOCK_CODE, createStepUp } from "./step-up";

let n = 0;
const KEY = () => ({ idempotencyKey: `ic-${++n}` });
const CODE = { mfa_code: MOCK_CODE };
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return `${e.status} ${e.code}`;
    throw e;
  }
  return "ok";
};
function setup(me: string = TEAM_EMAILS.ada) {
  return createMockPlatform({
    delayMs: 0,
    me: () => me,
    stepUp: createStepUp(),
  });
}

describe("the demo's interactive consultations (core 1.51.0)", () => {
  it("is on by default, and its replies pass the strict reader", async () => {
    const m = setup();
    for (const id of ["h_northgate", "h_pilot", "h_hilltop", "h_eastbrook"]) {
      const r = await m.getInteractive(id);
      expect(readHospitalInteractive(r, id)).toEqual(r);
      expect(r.position).toBe("clarify_and_follow_ups");
    }
    // A cloud hospital is capped at shadow.
    expect((await m.getInteractive("h_pilot")).effective_position).toBe(
      "shadow",
    );
    expect(await code(m.getInteractive("h_nowhere"))).toBe("404 not_found");
  });

  it("lowers with no code; raises only with one", async () => {
    const m = setup();
    const low = await m.setInteractive(
      "h_northgate",
      { position: "clarify", ceilings: { follow_ups: 1 } },
      KEY(),
    );
    expect(low.position).toBe("clarify");
    expect(low.effective.follow_ups).toBe(1);
    expect(
      await code(
        m.setInteractive(
          "h_northgate",
          { ceilings: { follow_ups: null } },
          KEY(),
        ),
      ),
    ).toBe("403 mfa_required");
    const up = await m.setInteractive(
      "h_northgate",
      { position: "clarify_and_follow_ups", ...CODE },
      KEY(),
    );
    expect(up.position).toBe("clarify_and_follow_ups");
  });

  it("refuses a position above shadow on a cloud route, a stale version, and an auditor", async () => {
    const m = setup();
    expect(
      await code(
        m.setInteractive("h_pilot", { position: "clarify", ...CODE }, KEY()),
      ),
    ).toBe("409 route_unsupported");
    expect(
      (await m.setInteractive("h_pilot", { position: "off" }, KEY())).position,
    ).toBe("off");
    const cur = await m.getInteractive("h_northgate");
    const saved = await m.setInteractive(
      "h_northgate",
      { limits: { open_hours: 4 }, settings_version: cur.settings_version! },
      KEY(),
    );
    expect(saved.settings_version).toBe(cur.settings_version! + 1);
    expect(
      await code(
        m.setInteractive(
          "h_northgate",
          {
            limits: { open_hours: 1 },
            settings_version: cur.settings_version!,
          },
          KEY(),
        ),
      ),
    ).toBe("409 conflict");
    // No settings yet: limits can't be set.
    expect(
      await code(
        m.setInteractive(
          "h_hilltop",
          { limits: { follow_ups: 1 }, settings_version: 1 },
          KEY(),
        ),
      ),
    ).toBe("409 conflict");
    expect(
      await code(
        setup(TEAM_EMAILS.kemi).setInteractive(
          "h_northgate",
          { position: "off" },
          KEY(),
        ),
      ),
    ).toBe("403 forbidden");
  });
});

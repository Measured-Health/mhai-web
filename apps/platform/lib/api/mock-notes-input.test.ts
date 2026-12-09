import { describe, expect, it } from "vitest";
import { ApiError } from "@mhai/api-client/errors";
import { TEAM_EMAILS } from "./fixtures";
import { createMockPlatform } from "./mock";
import { readHospitalNotesInput } from "./notes-input-contract";
import { MOCK_CODE, createStepUp } from "./step-up";

// The demo's "Paste your clinical notes" switch (core 1.54.0).
let n = 0;
const KEY = () => ({ idempotencyKey: `notes-${++n}` });
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return `${e.status} ${e.code}`;
    throw e;
  }
  return "ok";
};
const setup = () =>
  createMockPlatform({
    delayMs: 0,
    me: () => TEAM_EMAILS.ada,
    stepUp: createStepUp(),
  });

describe("the demo's notes input switch (core 1.54.0)", () => {
  it("is off by default; its replies pass the strict reader", async () => {
    const m = setup();
    const r = await m.getNotesInput("h_hilltop");
    expect(r).toEqual({
      hospital_id: "h_hilltop",
      enabled: false,
      available: false,
    });
    expect(readHospitalNotesInput(r, "h_hilltop")).toEqual(r);
    expect(await code(m.getNotesInput("h_nowhere"))).toBe("404 not_found");
  });

  it("turns on only with a code, and off with none", async () => {
    const m = setup();
    expect(
      await code(
        m.setNotesInput("h_hilltop", { enabled: true } as never, KEY()),
      ),
    ).toBe("403 mfa_required");
    expect(
      await code(
        m.setNotesInput("h_hilltop", { enabled: "yes" } as never, KEY()),
      ),
    ).toBe("422 validation_failed");
    const on = await m.setNotesInput(
      "h_hilltop",
      { enabled: true, mfa_code: MOCK_CODE },
      KEY(),
    );
    expect(on.enabled).toBe(true);
    const off = await m.setNotesInput("h_hilltop", { enabled: false }, KEY());
    expect(off).toMatchObject({ enabled: false, available: false });
  });
});

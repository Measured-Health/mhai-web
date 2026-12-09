import { describe, expect, it } from "vitest";
import { ApiError } from "@mhai/api-client/errors";
import { readHospitalNotesInput } from "./notes-input-contract";

// A hospital's "Paste your clinical notes" (core 1.54.0), read failing closed.
const ok = { hospital_id: "h1", enabled: true, available: true };
const bad = new ApiError(502, "bad_gateway");

describe("readHospitalNotesInput", () => {
  it("reads core's reply, on, off, or on for the hospital only", () => {
    expect(readHospitalNotesInput(ok, "h1")).toEqual(ok);
    for (const v of [
      { ...ok, enabled: false, available: false },
      { ...ok, available: false },
    ])
      expect(readHospitalNotesInput(v, "h1")).toEqual(v);
  });

  it("fails closed: another hospital, an extra key, parts that disagree", () => {
    for (const [v, id] of [
      [ok, "h2"],
      [{ ...ok, extra: 1 }, "h1"],
      [{ ...ok, enabled: false }, "h1"],
      [{ ...ok, enabled: "true" }, "h1"],
      [{ hospital_id: "h1", enabled: true }, "h1"],
      [null, "h1"],
    ] as const)
      expect(() => readHospitalNotesInput(v, id)).toThrow(bad);
  });
});

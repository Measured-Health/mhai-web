import { afterEach, describe, expect, it, vi } from "vitest";
import { analysisOn, canUseNamedAccess } from "../auth/types";
import { stepsFor, toUser, type ApiUser } from "./map-user";

describe("toUser", () => {
  it("maps what the API sends and nulls what it doesn't", () => {
    expect(toUser({ username: "a.reyes", role: "clinician" })).toEqual({
      username: "a.reyes",
      email: null,
      displayName: "a.reyes",
      fullName: null,
      roles: ["clinician"],
      roleTitle: null,
      specialty: null,
      hospital: null,
      mfaEnabled: false,
      backupCodesLeft: null,
      idleMinutes: 30,
    });
    expect(
      toUser({ username: "u", role: "clinician", full_name: "Dr. Ana Reyes" })
        .displayName,
    ).toBe("Dr. Ana Reyes");
  });
  it("reads core's user (contract v1.2.0): hospital object, no username", () => {
    const core = {
      id: "0b5c4e1a-1d2e-4f00-9a00-000000000001",
      role: "clinician",
      roles: ["clinician"],
      email: "it@hit.example.test",
      display_name: "Synthetic IT Clinician",
      hospital: {
        id: "0b5c4e1a-1d2e-4f00-9a00-000000000002",
        name: "Synthetic Hospital HIT",
      },
      mfa_enabled: false,
    } as unknown as ApiUser;
    const u = toUser(core);
    expect(u.hospital).toBe("Synthetic Hospital HIT");
    // The stable id binds the offline outbox to this person.
    expect(u.username).toBe("0b5c4e1a-1d2e-4f00-9a00-000000000001");
    expect(u.displayName).toBe("Synthetic IT Clinician");
  });
  it("refuses a user with no stable id: the outbox is never keyed by an empty name", () => {
    for (const u of [
      { role: "clinician", email: "a@hit.example.test" },
      { role: "clinician", id: "", username: "" },
      { role: "clinician", id: 7 },
    ])
      expect(() => toUser(u as unknown as ApiUser)).toThrow();
  });
  it("a hospital that is neither a name nor {name} is null, never rendered", () => {
    for (const hospital of [{ id: "x" }, 42, ["a"], { name: 7 }])
      expect(
        toUser({
          username: "u",
          role: "clinician",
          hospital,
        } as unknown as ApiUser).hospital,
      ).toBeNull();
  });
  it("treats an unknown role as non-clinical", () => {
    expect(toUser({ username: "u", role: "system" }).roles).toEqual([
      "researcher",
    ]);
  });
  it("reads combined roles and keeps only known ones (R1)", () => {
    expect(
      toUser({
        username: "u",
        role: "clinician",
        roles: ["clinician", "hospital_admin", "root"],
      }).roles,
    ).toEqual(["clinician", "hospital_admin"]);
  });
  it("falls back to the single role when roles is missing", () => {
    expect(toUser({ username: "u", role: "hospital_admin" }).roles).toEqual([
      "hospital_admin",
    ]);
  });
  it("never repeats a role", () => {
    expect(
      toUser({
        username: "u",
        role: "clinician",
        roles: ["clinician", "clinician"],
      }).roles,
    ).toEqual(["clinician"]);
  });
});

describe("toUser analysis switch", () => {
  afterEach(() => vi.unstubAllEnvs());
  const base = { username: "u", role: "clinician" };
  it("analysis is on only when the API says so and it is signed off", () => {
    const on = { ...base, features: { analysis: true } };
    expect(toUser(on).features).toBeUndefined();
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    expect(toUser(on).features).toEqual({ analysis: true });
    expect(toUser(base).features).toBeUndefined();
    expect(
      toUser({ ...base, features: { analysis: false } }).features,
    ).toBeUndefined();
  });
  it("an unknown features value reads off", () => {
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    for (const features of ["yes", 1, null, [], { analysis: "true" }])
      expect(
        analysisOn(toUser({ ...base, features } as unknown as ApiUser)),
      ).toBe(false);
  });
  it("named is on only with analysis on and the key set", () => {
    const on = { ...base, features: { analysis: true, named_access: true } };
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "true");
    // Analysis not signed off: neither switch.
    expect(toUser(on).features).toBeUndefined();
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    expect(toUser(on).features).toEqual({ analysis: true, named: true });
    // The API doesn't turn analysis on: named stays off too.
    expect(toUser(base).features).toBeUndefined();
    // The API's flag absent, false or a string: off.
    for (const named_access of [undefined, false, "true"])
      expect(
        toUser({
          ...base,
          features: { analysis: true, named_access },
        } as unknown as ApiUser).features,
      ).toEqual({ analysis: true });
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "TRUE");
    expect(toUser(on).features).toEqual({ analysis: true });
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "");
    expect(toUser(on).features).toEqual({ analysis: true });
  });
  it("the API's named_access alone doesn't turn it on", () => {
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    const named = {
      ...base,
      roles: ["clinician", "analyst"],
      features: { analysis: true, named_access: true },
    };
    expect(toUser(named).features).toEqual({ analysis: true });
    expect(canUseNamedAccess(toUser(named))).toBe(false);
    vi.stubEnv("NAMED_ACCESS_SIGNED_OFF", "true");
    expect(
      toUser({ ...named, features: { named_access: true } }).features,
    ).toBeUndefined();
    expect(canUseNamedAccess(toUser(named))).toBe(true);
  });
  it("analyst is a known role", () => {
    expect(toUser({ ...base, roles: ["clinician", "analyst"] }).roles).toEqual([
      "clinician",
      "analyst",
    ]);
  });
});

describe("stepsFor", () => {
  it("derives first sign-in steps without guessing", () => {
    expect(stepsFor({ username: "u", role: "clinician" })).toEqual([]);
    expect(
      stepsFor({
        username: "u",
        role: "clinician",
        must_change_password: true,
        mfa_enabled: false,
      }),
    ).toEqual(["password", "mfa", "terms"]);
    expect(
      stepsFor({ username: "u", role: "clinician", mfa_enabled: true }),
    ).toEqual([]);
  });
  it("asks for terms only when the API says they were never accepted", () => {
    expect(
      stepsFor({ username: "u", role: "clinician", terms_accepted_at: null }),
    ).toEqual(["terms"]);
    expect(
      stepsFor({
        username: "u",
        role: "clinician",
        terms_accepted_at: "2026-10-01T00:00:00Z",
      }),
    ).toEqual([]);
    expect(
      stepsFor({
        username: "u",
        role: "clinician",
        must_change_password: true,
        terms_accepted_at: null,
      }),
    ).toEqual(["password", "terms"]);
  });
});

describe("toUser notes switch (core 1.54.0)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const clinician = {
    username: "u",
    role: "clinician",
    roles: ["clinician"],
    mfa_enabled: true,
  };
  it("is on only when the API says so, for a clinician with two-step on", () => {
    const on = { ...clinician, features: { notes_input: true } };
    expect(toUser(on).features).toEqual({ analysis: false, notes: true });
    expect(toUser(clinician).features).toBeUndefined();
    expect(
      toUser({ ...on, mfa_enabled: false }).features?.notes,
    ).toBeUndefined();
    expect(
      toUser({ ...on, role: "hospital_admin", roles: ["hospital_admin"] })
        .features?.notes,
    ).toBeUndefined();
    for (const notes_input of [undefined, false, "true", 1])
      expect(
        toUser({
          ...clinician,
          features: { notes_input },
        } as unknown as ApiUser).features,
      ).toBeUndefined();
  });
  it("sits beside Analysis without turning it on", () => {
    vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    const both = {
      ...clinician,
      features: { analysis: true, notes_input: true },
    };
    expect(toUser(both).features).toEqual({ analysis: true, notes: true });
    const notesOnly = { ...clinician, features: { notes_input: true } };
    expect(analysisOn(toUser(notesOnly))).toBe(false);
  });
});

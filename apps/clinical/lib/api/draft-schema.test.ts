import { describe, expect, it } from "vitest";
import { emptyForm, type FormValues } from "../form-schema";
import {
  DRAFT_IN,
  DRAFT_OUT,
  DRAFT_TEXT_MAX,
  fromDraftFields,
  isEmptyDraft,
  toDraftFields,
} from "./draft-schema";

const FORM: FormValues = {
  age: "54",
  sex: "female",
  urgency: "urgent",
  symptoms: ["Synthetic cough"],
  question: "Synthetic question\nwith a second line",
  specialty: "Diagnosis",
  history: "",
};

describe("draft schema", () => {
  it("turns the form into a draft and back", () => {
    const f = toDraftFields(FORM);
    expect(DRAFT_IN.safeParse({ fields: f }).success).toBe(true);
    expect(fromDraftFields(f)).toEqual(FORM);
  });

  it("an empty form is empty, and never a valid body", () => {
    const f = toDraftFields(emptyForm);
    expect(isEmptyDraft(f)).toBe(true);
    expect(DRAFT_IN.safeParse({ fields: f }).success).toBe(false);
    expect(isEmptyDraft(toDraftFields({ ...emptyForm, question: "  " }))).toBe(
      true,
    );
  });

  it("trims or drops what core would refuse, never sends it", () => {
    const f = toDraftFields({
      ...FORM,
      age: "4O",
      symptoms: ["a\nb", "  ", ...Array(30).fill("x")],
      question: "q\u0000" + "é".repeat(DRAFT_TEXT_MAX + 10),
      specialty: "<b>",
      history: "h\u2028",
    });
    expect(f.age).toBe("");
    expect(f.symptoms[0]).toBe("a b");
    expect(f.symptoms).toHaveLength(20);
    expect(Array.from(f.question)).toHaveLength(DRAFT_TEXT_MAX);
    expect(f.question).not.toContain("\u0000");
    expect(f.specialty).toBe("");
    expect(f.history).toBe("h ");
    expect(DRAFT_IN.safeParse({ fields: f }).success).toBe(true);
  });

  it("refuses extra keys, user ids and bad patient ids in the body", () => {
    const fields = toDraftFields(FORM);
    for (const bad of [
      { fields, user_id: "u1" },
      { fields: { ...fields, name: "x" } },
      { fields, patient_id: "not-a-uuid" },
      { fields, patient_id: "00000000-0000-0000-0000-000000000000" },
      { fields: { ...fields, age: "1000" } },
      { fields: { ...fields, sex: "x" } },
    ])
      expect(DRAFT_IN.safeParse(bad).success).toBe(false);
    expect(
      DRAFT_IN.safeParse({
        fields,
        patient_id: "6f1c2b01-5e1d-4c3b-9a7e-000000000101",
      }).success,
    ).toBe(true);
  });

  it("reads core's reply strictly", () => {
    const draft = {
      fields: toDraftFields(FORM),
      patient_id: null,
      saved_at: "2026-12-01T10:00:00Z",
      expires_at: "2026-12-02T10:00:00Z",
    };
    expect(DRAFT_OUT.safeParse({ draft }).success).toBe(true);
    expect(DRAFT_OUT.safeParse({ draft: null }).success).toBe(true);
    expect(DRAFT_OUT.safeParse({ draft, extra: 1 }).success).toBe(false);
    expect(
      DRAFT_OUT.safeParse({ draft: { ...draft, user_id: "u" } }).success,
    ).toBe(false);
    // Only an id: never a name or MRN, never a malformed id.
    expect(
      DRAFT_OUT.safeParse({ draft: { ...draft, patient_id: "x" } }).success,
    ).toBe(false);
    expect(
      DRAFT_OUT.safeParse({
        draft: {
          ...draft,
          patient_id: "6f1c2b01-5e1d-4c3b-9a7e-000000000101",
          patient: { full_name: "Synthetic Name", mrn: "SYN-1" },
        },
      }).success,
    ).toBe(false);
  });
});

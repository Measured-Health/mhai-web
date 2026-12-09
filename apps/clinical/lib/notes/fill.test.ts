import { describe, expect, it } from "vitest";
import { MOCK_NOTES_EXAMPLE, readMockNotes } from "../api/mock-notes";
import type { NotesExtract } from "../api/notes-schema";
import { emptyForm } from "../form-schema";
import {
  fillForm,
  historyText,
  notesPieces,
  questionText,
  symptomText,
  vitalsLine,
} from "./fill";

// Filling the form from notes (core design §6). Synthetic notes only.
const X = readMockNotes(MOCK_NOTES_EXAMPLE);
const blank = (): NotesExtract => ({
  lexicon_version: "1",
  masked_notes: "x".repeat(200),
  fields: {
    age: null,
    sex: null,
    pregnancy: null,
    complaints: [],
    vitals: {},
    findings: [],
    tests: [],
    medications: [],
    history: [],
    allergies: [],
    negatives: [],
    question: null,
    unplaced: [],
  },
  not_found: [],
  conflicts: [],
  abbreviations: { expanded: [], unread: [], ambiguous: [] },
});
const item = (text: string, at = 0) => ({
  text,
  spans: [[at, at + 1] as [number, number]],
  duration: null,
});

describe("fillForm", () => {
  it("fills an empty form: age, sex, symptoms and the question; never priority or specialty", () => {
    const r = fillForm(emptyForm, X);
    expect(r.values.age).toBe("33");
    expect(r.values.sex).toBe("female");
    expect(r.values.symptoms).toEqual([
      "Fever for 3 days (x3/7)",
      "Headache (HA)",
      "RLQ pain",
    ]);
    expect(r.values.question).toMatch(/^\?appendicitis vs ectopic\n/);
    expect(r.values.question).toMatch(
      /Vital signs: T 38\.6 °C, BP 110\/70, pulse 104 \/min/,
    );
    expect(r.values.question).toMatch(/Results: Malaria RDT negative/);
    expect(r.values.question).toMatch(/Not present: Vomiting/);
    expect(r.values.urgency).toBe("");
    expect(r.values.specialty).toBe("");
    expect(r.filled).toEqual(["age", "sex", "symptoms", "question"]);
    expect(r.conflicts).toEqual([]);
  });

  it("never overwrites what the clinician typed, and lists a disagreement", () => {
    const typed = {
      ...emptyForm,
      age: "43",
      sex: "male" as const,
      symptoms: ["Cough"],
      question: "Typed question about the patient",
    };
    const r = fillForm(typed, X);
    expect(r.values).toEqual(typed);
    expect(r.filled).toEqual([]);
    expect(r.conflicts).toEqual([
      { field: "age", notes: "33 years", form: "43 years" },
      { field: "sex", notes: "female", form: "male" },
    ]);
    expect(r.kept).toEqual(["symptoms", "question"]);
  });

  it("an age under a year: 0 in the form and the age as said in the question", () => {
    const x = blank();
    x.fields.age = {
      value: 8,
      unit: "month",
      text: "8 months",
      spans: [[0, 4]],
    };
    const r = fillForm(emptyForm, x);
    expect(r.values.age).toBe("0");
    expect(r.values.question).toBe("Age: 8 months");
  });

  it("puts pregnancy, past history, medicines and allergies in the history", () => {
    const x = blank();
    x.fields.pregnancy = {
      status: "pregnant",
      gestation_weeks: 32,
      spans: [[0, 2]],
    };
    x.fields.history = [item("Peptic ulcer disease (PUD)", 3)];
    x.fields.medications = [item("amlodipine 10mg once daily (od)", 5)];
    x.fields.allergies = [item("No known drug allergies (NKDA)", 7)];
    const r = fillForm(emptyForm, x);
    expect(r.values.history).toBe(
      [
        "Pregnancy: pregnant, 32 weeks",
        "Past history: Peptic ulcer disease (PUD)",
        "Current medicines: amlodipine 10mg once daily (od)",
        "Allergies: No known drug allergies (NKDA)",
      ].join("\n"),
    );
    expect(r.filled).toEqual(["history"]);
    expect(r.spans.history).toHaveLength(4);
  });

  it("never drops text: other notes go into the question, and nothing is cut when too long", () => {
    const x = blank();
    x.fields.unplaced = [item("fitted twice this morning")];
    expect(questionText(x)).toBe("Other notes: fitted twice this morning");
    x.fields.unplaced = [item("y".repeat(2100))];
    const r = fillForm(emptyForm, x);
    expect(r.values.question).toHaveLength("Other notes: ".length + 2100);
    expect(r.tooLong).toEqual(["question"]);
  });

  it("fills only the empty fields of a part-typed form", () => {
    const r = fillForm({ ...emptyForm, age: "33" }, X);
    expect(r.values.age).toBe("33");
    expect(r.filled).not.toContain("age");
    expect(r.conflicts).toEqual([]);
    expect(r.filled).toContain("sex");
  });
});

describe("the words", () => {
  it("writes a duration once when the notes said it in words", () => {
    expect(
      symptomText({
        text: "Cough",
        spans: [[0, 1]],
        duration: { value: 2, unit: "day", text: "for 2 days" },
      }),
    ).toBe("Cough for 2 days");
    expect(
      symptomText({
        text: "Cough",
        spans: [[0, 1]],
        duration: { value: null, unit: null, text: "e don tey" },
      }),
    ).toBe("Cough (e don tey)");
  });
  it("writes a blood pressure as one reading", () => {
    expect(
      vitalsLine({
        systolic_bp: { value: 90, text: "90 mmHg", raw: "90", spans: [[0, 1]] },
        diastolic_bp: {
          value: 60,
          text: "60 mmHg",
          raw: "60",
          spans: [[0, 1]],
        },
        spo2: { value: 88, text: "88%", raw: "88", spans: [[2, 3]] },
      }),
    ).toBe("BP 90/60, SpO2 88%");
  });
  it("says not pregnant plainly", () => {
    const x = blank();
    x.fields.pregnancy = {
      status: "not_pregnant",
      gestation_weeks: null,
      spans: [[0, 1]],
    };
    expect(historyText(x)).toBe("Pregnancy: not pregnant");
  });
});

describe("notesPieces", () => {
  it("cuts by code points, so a mark after an emoji lands on the right text", () => {
    const masked = "\u{1F912} 33F, fever";
    const pieces = notesPieces(masked, [[2, 5]], [[7, 12]]);
    expect(pieces.map((p) => p.text).join("")).toBe(masked);
    expect(pieces.find((p) => p.marked)?.text).toBe("33F");
    expect(pieces.find((p) => p.active)?.text).toBe("fever");
  });
  it("ignores a span past the end instead of failing", () => {
    expect(notesPieces("abc", [[1, 99]]).map((p) => p.text)).toEqual([
      "a",
      "bc",
    ]);
  });
});

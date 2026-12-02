import { describe, expect, it } from "vitest";
import {
  CATALOGUE_ITEMS,
  type CatalogueCode,
} from "@/lib/api/clarify-fixtures";
import {
  buildClarificationTurn,
  buildFollowUp,
  emptyItem,
  itemValue,
  type ItemState,
} from "./clarify-form";
import { readInput, type ClarInput, type ClarItem } from "./read";

const input = (c: CatalogueCode): ClarInput =>
  readInput(structuredClone(CATALOGUE_ITEMS[c].input))!;
const item = (c: CatalogueCode): ClarItem => ({
  code: c,
  label: CATALOGUE_ITEMS[c].label,
  reason: CATALOGUE_ITEMS[c].reason,
  input: input(c),
});
const st = (p: Partial<ItemState>, c?: CatalogueCode): ItemState => ({
  ...(c ? emptyItem(input(c)) : { unavailable: false, values: {}, ticked: [] }),
  ...p,
});
const value = (c: CatalogueCode, p: Partial<ItemState>) =>
  itemValue(input(c), st(p, c));

describe("the clarification form: client checks mirror the catalogue's bounds", () => {
  it("number: a JSON number within its bounds", () => {
    expect(value("weight_kg", { values: { value: "12.5" } })).toEqual({
      value: 12.5,
    });
    expect(value("weight_kg", { values: { value: "0.3" } })).toEqual({
      value: 0.3,
    });
    for (const bad of ["", "0.2", "401", "12kg", "1,5", "abc", "1e3"])
      expect(value("weight_kg", { values: { value: bad } })).toHaveProperty(
        "error",
      );
  });

  it("age: {value, unit}, within that unit's bounds", () => {
    expect(value("age", { values: { value: "18", unit: "months" } })).toEqual({
      value: { value: 18, unit: "months" },
    });
    expect(
      value("age", { values: { value: "61", unit: "months" } }),
    ).toHaveProperty("error");
    expect(
      value("age", { values: { value: "91", unit: "days" } }),
    ).toHaveProperty("error");
    expect(value("age", { values: { value: "3" } })).toHaveProperty("error");
    expect(
      value("age", { values: { value: "3", unit: "weeks" } }),
    ).toHaveProperty("error");
  });

  it("choice: {value}, with the extra only for its choice and only whole numbers", () => {
    expect(
      value("pregnancy_status", { values: { value: "not_pregnant" } }),
    ).toEqual({
      value: { value: "not_pregnant" },
    });
    expect(
      value("pregnancy_status", { values: { value: "pregnant" } }),
    ).toEqual({
      value: { value: "pregnant" },
    });
    expect(
      value("pregnancy_status", {
        values: { value: "pregnant", gestation_weeks: "20" },
      }),
    ).toEqual({ value: { value: "pregnant", gestation_weeks: 20 } });
    // The extra is never sent with another choice.
    expect(
      value("pregnancy_status", {
        values: { value: "not_known", gestation_weeks: "20" },
      }),
    ).toEqual({ value: { value: "not_known" } });
    for (const w of ["0", "46", "20.5"])
      expect(
        value("pregnancy_status", {
          values: { value: "pregnant", gestation_weeks: w },
        }),
      ).toHaveProperty("error");
    expect(
      value("pregnancy_status", { values: { value: "maybe" } }),
    ).toHaveProperty("error");
    expect(value("pregnancy_status", {})).toHaveProperty("error");
  });

  it("checklist: signs in catalogue order, or None of these alone; something must be ticked", () => {
    expect(
      value("danger_signs_child", {
        ticked: ["convulsions", "unable_to_drink"],
      }),
    ).toEqual({ value: ["unable_to_drink", "convulsions"] });
    expect(value("danger_signs_child", { ticked: ["none"] })).toEqual({
      value: ["none"],
    });
    expect(value("danger_signs_child", { ticked: [] })).toHaveProperty("error");
    expect(
      value("danger_signs_child", { ticked: ["none", "convulsions"] }),
    ).toHaveProperty("error");
    expect(value("danger_signs_child", { ticked: ["fever"] })).toHaveProperty(
      "error",
    );
  });

  it("fields: only those filled, each in bounds, at least min_filled", () => {
    expect(
      value("vital_signs", {
        values: { heart_rate: "128", spo2: "", temperature: "38.4" },
      }),
    ).toEqual({ value: { heart_rate: 128, temperature: 38.4 } });
    expect(value("vital_signs", { values: {} })).toHaveProperty("error");
    expect(value("vital_signs", { values: { spo2: "101" } })).toHaveProperty(
      "error",
    );
    expect(
      value("key_findings", {
        values: { malaria_test: "positive", haemoglobin: "7.1" },
      }),
    ).toEqual({ value: { haemoglobin: 7.1, malaria_test: "positive" } });
    expect(
      value("key_findings", { values: { malaria_test: "maybe" } }),
    ).toHaveProperty("error");
  });

  it("Not available is an answer of its own, whatever was typed", () => {
    expect(
      value("weight_kg", { unavailable: true, values: { value: "9999" } }),
    ).toEqual({
      unavailable: true,
    });
  });
});

describe("buildClarificationTurn", () => {
  it("sends every requested code exactly once, in answers or unavailable", () => {
    const r = buildClarificationTurn(
      "0f0f0f0f-0f0f-4f0f-8f0f-000000000001",
      [item("weight_kg"), item("danger_signs_child"), item("pregnancy_status")],
      {
        weight_kg: st({ values: { value: "12" } }),
        danger_signs_child: st({ ticked: ["none"] }),
        pregnancy_status: st({ unavailable: true }),
      },
    );
    expect(r).toEqual({
      ok: true,
      turn: {
        kind: "clarification",
        clarification_id: "0f0f0f0f-0f0f-4f0f-8f0f-000000000001",
        answers: { weight_kg: 12, danger_signs_child: ["none"] },
        unavailable: ["pregnancy_status"],
      },
    });
  });

  it("sends nothing while any item needs fixing, and says which", () => {
    const r = buildClarificationTurn("c", [item("weight_kg"), item("age")], {
      weight_kg: st({ values: { value: "500" } }),
    });
    expect(r.ok).toBe(false);
    expect(Object.keys((r as { errors: object }).errors).sort()).toEqual([
      "age",
      "weight_kg",
    ]);
  });
});

describe("buildFollowUp", () => {
  it("takes 3 to 1,000 characters, trimmed, counted as core counts them", () => {
    expect(buildFollowUp("  What if she is pregnant?  ", 1000)).toEqual({
      kind: "follow_up",
      question: "What if she is pregnant?",
    });
    expect(buildFollowUp("ok", 1000)).toBeNull();
    expect(buildFollowUp("   ", 1000)).toBeNull();
    expect(buildFollowUp("x".repeat(1001), 1000)).toBeNull();
    // 1,000 characters outside the basic plane: 2,000 UTF-16 units, still fine.
    expect(buildFollowUp("😀".repeat(1000), 1000)).not.toBeNull();
  });
});

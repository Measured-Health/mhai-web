// The "MHAI needs more details" form (design §4.3, §6.2), as plain data:
// the state of each item, its client-side checks (mirroring the catalogue
// input's bounds; core is authoritative and answers 422
// `clarification_mismatch`) and the clarification turn it sends. Every
// requested code appears exactly once, in `answers` or in `unavailable`.
import type { ClarificationValue, TurnCreateIn } from "../api/thread-contract";
import type { ClarInput, ClarItem } from "./read";

export interface ItemState {
  /** "Not available": an honest answer; the value is not sent. */
  unavailable: boolean;
  /** Typed or chosen values by key: `value`, `unit`, an extra's key, a field's key. */
  values: Record<string, string>;
  /** Ticked checklist values (the "None of these" value alone, or signs). */
  ticked: string[];
}

export const emptyItem = (input: ClarInput): ItemState => ({
  unavailable: false,
  values:
    input.type === "age" && input.units.length === 1
      ? { unit: input.units[0]!.unit }
      : {},
  ticked: [],
});

const NUMBER = /^-?\d{1,6}(\.\d{1,3})?$/;
/** A typed number, or null when it isn't one (no commas, no words). */
export function parseNumber(s: string | undefined): number | null {
  const t = (s ?? "").trim();
  if (!NUMBER.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const fmt = (n: number) => String(n);
const range = (min: number, max: number, unit: string) =>
  `${fmt(min)} to ${fmt(max)}${unit ? ` ${unit}` : ""}`;
const OR_NA = ", or choose Not available";

/**
 * The item's value as core takes it, or a plain message saying what to
 * fix. Not available: no value, no message.
 */
export function itemValue(
  input: ClarInput,
  s: ItemState,
): { value: ClarificationValue } | { error: string } | { unavailable: true } {
  if (s.unavailable) return { unavailable: true };
  switch (input.type) {
    case "number": {
      const n = parseNumber(s.values.value);
      if (n === null || n < input.min || n > input.max)
        return {
          error: `Enter a number from ${range(input.min, input.max, input.unit)}${OR_NA}.`,
        };
      return { value: n };
    }
    case "age": {
      const u = input.units.find((x) => x.unit === s.values.unit);
      const n = parseNumber(s.values.value);
      if (!u) return { error: `Choose days, months or years${OR_NA}.` };
      if (n === null || n < u.min || n > u.max)
        return {
          error: `Enter an age from ${range(u.min, u.max, u.unit)}${OR_NA}.`,
        };
      return { value: { value: n, unit: u.unit } };
    }
    case "choice": {
      const v = s.values.value;
      if (!v || !input.choices.some((c) => c.value === v))
        return { error: `Choose one${OR_NA}.` };
      const out: Record<string, number | string> = { value: v };
      const x = input.extra;
      if (x && v === x.when) {
        const raw = (s.values[x.key] ?? "").trim();
        if (raw !== "") {
          const n = parseNumber(raw);
          if (n === null || !Number.isInteger(n) || n < x.min || n > x.max)
            return {
              error: `${x.label}: enter a whole number from ${fmt(x.min)} to ${fmt(x.max)}, or leave it empty.`,
            };
          out[x.key] = n;
        } else if (x.required)
          return {
            error: `${x.label}: enter a whole number from ${fmt(x.min)} to ${fmt(x.max)}.`,
          };
      }
      return { value: out };
    }
    case "checklist": {
      const known = new Set(input.choices.map((c) => c.value));
      const t = [...new Set(s.ticked)];
      if (t.length === 0)
        return {
          error: `Tick what applies, or "${input.none.label}"${OR_NA}.`,
        };
      if (t.includes(input.none.value))
        return t.length === 1
          ? { value: [input.none.value] }
          : { error: `"${input.none.label}" can't be ticked with a sign.` };
      if (!t.every((v) => known.has(v)))
        return { error: `Tick what applies${OR_NA}.` };
      // In the catalogue's order.
      return {
        value: input.choices.map((c) => c.value).filter((v) => t.includes(v)),
      };
    }
    case "fields": {
      const out: Record<string, number | string> = {};
      for (const f of input.fields) {
        const raw = (s.values[f.key] ?? "").trim();
        if (raw === "") continue;
        if (f.kind === "choice") {
          if (!f.choices.some((c) => c.value === raw))
            return { error: `${f.label}: choose one of the options.` };
          out[f.key] = raw;
          continue;
        }
        const n = parseNumber(raw);
        if (n === null || n < f.min || n > f.max)
          return {
            error: `${f.label}: enter a number from ${range(f.min, f.max, f.unit)}.`,
          };
        out[f.key] = n;
      }
      const filled = Object.keys(out).length;
      if (filled < input.minFilled)
        return {
          error:
            input.minFilled === 1
              ? `Fill in at least one${OR_NA}.`
              : `Fill in at least ${input.minFilled}${OR_NA}.`,
        };
      return { value: out };
    }
  }
}

/**
 * The clarification turn for a whole form, or the message for each item
 * that needs fixing (keyed by code).
 */
export function buildClarificationTurn(
  clarificationId: string,
  items: ClarItem[],
  states: Record<string, ItemState>,
):
  | { ok: true; turn: Extract<TurnCreateIn, { kind: "clarification" }> }
  | { ok: false; errors: Record<string, string> } {
  const answers: Record<string, ClarificationValue> = {};
  const unavailable: string[] = [];
  const errors: Record<string, string> = {};
  for (const item of items) {
    const r = itemValue(item.input, states[item.code] ?? emptyItem(item.input));
    if ("error" in r) errors[item.code] = r.error;
    else if ("unavailable" in r) unavailable.push(item.code);
    else answers[item.code] = r.value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    turn: {
      kind: "clarification",
      clarification_id: clarificationId,
      answers,
      unavailable,
    },
  };
}

/** A follow-up's length as core counts it (characters, not UTF-16 units). */
export const charCount = (s: string) => [...s].length;
export const FOLLOW_UP_MIN = 3;

/** The follow-up turn, or null when it is too short or too long. */
export function buildFollowUp(
  text: string,
  max: number,
): Extract<TurnCreateIn, { kind: "follow_up" }> | null {
  const q = text.trim();
  const n = charCount(q);
  if (n < FOLLOW_UP_MIN || n > max) return null;
  return { kind: "follow_up", question: q };
}

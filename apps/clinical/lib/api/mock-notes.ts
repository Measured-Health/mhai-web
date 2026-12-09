// The demo's "Paste your clinical notes" (core 1.54.0), for mock mode and
// tests. It is not core's reader: a few patterns of common clerking
// shorthand, enough to show the review screen. It follows core's rules that
// the app sees: 422 for empty or too-long notes, 20 calls a minute, numbers
// hidden before reading, spans in code points of the notes as read, nothing
// kept but the times of past calls. Synthetic data only.
import { RateLimitedError } from "@mhai/api-client/errors";
import { ApiError } from "./errors";
import type { NotesClient } from "./notes";
import {
  NOT_FOUND_FIELDS,
  NOTES_MAX,
  notesLength,
  type NotesExtract,
  type NotesField,
  type NotesItem,
  type VitalKey,
} from "./notes-schema";

const MINUTE = 60_000;
export const MOCK_NOTES_PER_MINUTE = 20;

/** A synthetic clerking note that shows most of the review screen. */
export const MOCK_NOTES_EXAMPLE = [
  "33F, c/o fever x3/7, HA, RLQ pain. T 38.6, BP 110/70, PR 104.",
  "RDT neg. No vomiting. PT ? not done. Seen by RVS team.",
  "?appendicitis vs ectopic",
].join("\n");

/** Hidden as core's masker would: long digit runs (phone and record numbers). */
const NUMBER_RUN = /\d{7,}/g;

/** Known shorthand, as the demo reads it. */
const KNOWN: Record<string, string> = {
  HA: "headache",
  RLQ: "right lower quadrant",
  SOB: "shortness of breath",
  CP: "chest pain",
  RDT: "malaria rapid test",
  BP: "blood pressure",
  PR: "pulse rate",
  T: "temperature",
  HTN: "hypertension",
  DM: "diabetes mellitus",
  NKDA: "no known drug allergies",
};
const AMBIGUOUS: Record<string, string[]> = {
  PT: ["pregnancy test", "prothrombin time"],
  PID: ["pelvic inflammatory disease", "prolapsed intervertebral disc"],
};
const UNIT: Record<string, "day" | "week" | "month"> = {
  "7": "day",
  "52": "week",
  "12": "month",
};

type Span = [number, number];

export function createMockNotes({
  now = () => Date.now(),
  delayMs = 300,
  perMinute = MOCK_NOTES_PER_MINUTE,
}: {
  now?: () => number;
  delayMs?: number;
  perMinute?: number;
} = {}): NotesClient {
  let times: number[] = [];
  return {
    async extract(notes) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      if (notes.trim() === "" || notesLength(notes) > NOTES_MAX)
        throw new ApiError(422, "validation_failed");
      const t = now();
      times = times.filter((x) => t - x < MINUTE);
      if (times.length >= perMinute)
        throw new RateLimitedError(
          Math.max(1, Math.ceil((times[0]! + MINUTE - t) / 1000)),
          t,
        );
      times.push(t);
      return readMockNotes(notes);
    },
  };
}

/** The demo's reading of notes: synthetic patterns only. */
export function readMockNotes(notes: string): NotesExtract {
  const text = notes.normalize("NFC").replace(NUMBER_RUN, "[number hidden]");
  // UTF-16 index → code point offset, as core's spans count.
  const cp = (i: number) => Array.from(text.slice(0, i)).length;
  const span = (from: number, to: number): Span => [cp(from), cp(to)];
  const used: Span[] = [];
  const take = (from: number, to: number): Span => {
    const s = span(from, to);
    used.push(s);
    return s;
  };

  const fields: NotesExtract["fields"] = {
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
  };

  const ageSex = /\b(\d{1,3})\s?(?:yo\s?|y\s?)?([MF])\b/.exec(text);
  if (ageSex) {
    const s = take(ageSex.index, ageSex.index + ageSex[0].length);
    fields.age = {
      value: Number(ageSex[1]),
      unit: "year",
      text: `${ageSex[1]} years`,
      spans: [s],
    };
    const at = ageSex.index + ageSex[0].length - 1;
    fields.sex = {
      value: ageSex[2] === "F" ? "female" : "male",
      spans: [span(at, at + 1)],
    };
  }

  const co = /c\/o\s+([^.\n]+)/i.exec(text);
  if (co) {
    take(co.index, co.index + 3);
    let at = co.index + co[0].length - co[1]!.length;
    for (const part of co[1]!.split(",")) {
      const lead = part.length - part.trimStart().length;
      const raw = part.trim();
      const from = at + lead;
      at += part.length + 1;
      if (!raw) continue;
      const dur = /\s*x(\d+)\/(7|52|12)\b/.exec(raw);
      const name = dur ? raw.slice(0, dur.index) : raw;
      const meaning = KNOWN[name.toUpperCase()];
      const item: NotesItem = {
        text: meaning ? `${cap(meaning)} (${name})` : cap(name),
        spans: [take(from, from + raw.length)],
        duration: dur
          ? {
              value: Number(dur[1]),
              unit: UNIT[dur[2]!] ?? null,
              text: dur[0].trim(),
            }
          : null,
      };
      if (fields.complaints.length < 20) fields.complaints.push(item);
    }
  }

  const vital = (key: VitalKey, re: RegExp, unit = "") => {
    const m = re.exec(text);
    if (!m) return;
    const v = Number(m[1]);
    fields.vitals[key] = {
      value: v,
      text: `${m[1]}${unit}`,
      raw: m[1]!,
      spans: [take(m.index, m.index + m[0].length)],
    };
  };
  vital("temperature_c", /\bT\s?(\d{2}(?:\.\d)?)\b/, " °C");
  const bp = /\bBP\s?(\d{2,3})\/(\d{2,3})\b/.exec(text);
  if (bp) {
    const s = take(bp.index, bp.index + bp[0].length);
    fields.vitals.systolic_bp = {
      value: Number(bp[1]),
      text: `${bp[1]} mmHg`,
      raw: bp[1]!,
      spans: [s],
    };
    fields.vitals.diastolic_bp = {
      value: Number(bp[2]),
      text: `${bp[2]} mmHg`,
      raw: bp[2]!,
      spans: [s],
    };
  }
  vital("heart_rate", /\b(?:PR|HR|pulse)\s?(\d{2,3})\b/i, " /min");
  vital("spo2", /\bSpO2\s?(\d{2,3})%/i, "%");

  const rdt = /\bRDT\s+(neg|pos|\+ve|-ve)\b/i.exec(text);
  if (rdt) {
    const result = /^(neg|-ve)$/i.test(rdt[1]!) ? "negative" : "positive";
    fields.tests.push({
      name: "Malaria RDT",
      result,
      text: `Malaria RDT ${result}`,
      spans: [take(rdt.index, rdt.index + rdt[0].length)],
    });
  }

  for (const m of text.matchAll(/\b(?:no|nil|denies)\s+([a-z]+)/gi)) {
    fields.negatives.push({
      text: cap(m[1]!),
      spans: [take(m.index, m.index + m[0].length)],
      duration: null,
    });
  }

  const q = /(?:^|\n)\s*(\?[^\n]+)/.exec(text);
  if (q) {
    const from = q.index + q[0].length - q[1]!.length;
    fields.question = {
      text: q[1]!.trim(),
      spans: [take(from, from + q[1]!.length)],
      duration: null,
    };
  }

  const abbreviations: NotesExtract["abbreviations"] = {
    expanded: [],
    unread: [],
    ambiguous: [],
  };
  for (const m of text.matchAll(/\b[A-Z]{2,6}\b/g)) {
    const s = span(m.index, m.index + m[0].length);
    if (KNOWN[m[0]])
      abbreviations.expanded.push({
        text: m[0],
        meaning: KNOWN[m[0]],
        span: s,
      });
    else if (AMBIGUOUS[m[0]])
      abbreviations.ambiguous.push({
        text: m[0],
        meanings: AMBIGUOUS[m[0]],
        span: s,
      });
    else if (abbreviations.unread.length < 30)
      abbreviations.unread.push({ text: m[0], reason: "unknown", span: s });
  }

  // Sentences nothing took: "Other notes", never dropped. A full stop
  // ends one only before a space or the end (not in "38.6").
  for (const m of text.matchAll(/(?:[^.\n]|\.(?!\s|$))+/g)) {
    const lead = m[0].length - m[0].trimStart().length;
    const t = m[0].trim();
    const from = m.index + lead;
    const [a, b] = span(from, from + t.length);
    if (!t || used.some(([x, y]) => x < b && y > a)) continue;
    if (fields.unplaced.length < 30)
      fields.unplaced.push({ text: t, spans: [[a, b]], duration: null });
  }

  const empty = (k: NotesField) => {
    const v = fields[k];
    return (
      v === null ||
      (Array.isArray(v) ? v.length === 0 : Object.keys(v).length === 0)
    );
  };
  return {
    lexicon_version: "demo",
    masked_notes: text,
    fields,
    not_found: NOT_FOUND_FIELDS.filter(empty),
    conflicts: [],
    abbreviations,
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

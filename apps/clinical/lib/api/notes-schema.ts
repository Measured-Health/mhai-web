// "Paste your clinical notes" (core openapi 1.54.0, `POST /notes/extract`;
// core's docs/specs/2026-12-08-clinical-notes-input-design.md). Checked
// strictly on both sides of the BFF: the notes that go up, and the fields
// read from them that come back. The notes and the reply are clinical free
// text: memory only in the browser (never storage, the draft, the outbox,
// the URL, the title, a log, analytics or the query cache).
import { z } from "zod";

/** The most characters core reads: Unicode code points after NFC. */
export const NOTES_MAX = 6000;
/**
 * The largest body the BFF takes for `POST notes/extract`, in bytes: 6,000
 * code points of up to 4 bytes each, with room for JSON escapes.
 */
export const NOTES_BODY_MAX = 32 * 1024;
/** The longest `masked_notes` core sends (masking can lengthen the notes). */
export const MASKED_MAX = 6600;

/** Characters as core counts them: code points of the NFC form. */
export const notesLength = (s: string) => Array.from(s.normalize("NFC")).length;

/** The notes' code points, for slicing by core's spans (never UTF-16 indexes). */
export const codePoints = (s: string) => Array.from(s);

/** The body the BFF forwards: `{notes}` and nothing else, 1 to 6,000 characters, not only white space. */
export const NOTES_IN = z.strictObject({
  notes: z
    .string()
    .refine((s) => s.trim() !== "" && notesLength(s) <= NOTES_MAX),
});

const SPAN = z
  .tuple([
    z.number().int().min(0).max(MASKED_MAX),
    z.number().int().min(0).max(MASKED_MAX),
  ])
  .refine(([a, b]) => a < b);
const SPANS = z.array(SPAN).min(1).max(64);
const TEXT = z.string().min(1).max(MASKED_MAX);

const ITEM = z.strictObject({
  text: TEXT,
  spans: SPANS,
  duration: z
    .strictObject({
      value: z.number().min(0).max(100_000).nullable(),
      unit: z.enum(["hour", "day", "week", "month", "year"]).nullable(),
      text: TEXT,
    })
    .nullable(),
});

export const VITAL_KEYS = [
  "temperature_c",
  "systolic_bp",
  "diastolic_bp",
  "heart_rate",
  "respiratory_rate",
  "spo2",
  "weight_kg",
  "glucose_mg_dl",
] as const;
export type VitalKey = (typeof VITAL_KEYS)[number];

const VITAL = z.strictObject({
  value: z.number().min(0).max(100_000),
  text: TEXT,
  raw: TEXT,
  spans: SPANS,
});

const list = (max: number) => z.array(ITEM).max(max);

export const NOT_FOUND_FIELDS = [
  "age",
  "sex",
  "pregnancy",
  "complaints",
  "vitals",
  "findings",
  "tests",
  "medications",
  "history",
  "allergies",
  "negatives",
  "question",
] as const;
export type NotesField = (typeof NOT_FOUND_FIELDS)[number];

const ABBR_SPAN = SPAN;

/** `NotesExtractOut` as core sends it: these keys only, of these types. */
export const NOTES_OUT = z.strictObject({
  lexicon_version: z.string().min(1).max(64),
  masked_notes: z.string().min(1).max(MASKED_MAX),
  fields: z.strictObject({
    age: z
      .strictObject({
        value: z.number().int().min(0).max(200),
        unit: z.enum(["year", "month", "week", "day"]),
        text: TEXT,
        spans: SPANS,
      })
      .nullable(),
    sex: z
      .strictObject({ value: z.enum(["female", "male"]), spans: SPANS })
      .nullable(),
    pregnancy: z
      .strictObject({
        status: z.enum(["pregnant", "not_pregnant"]),
        gestation_weeks: z.number().int().min(0).max(45).nullable(),
        spans: SPANS,
      })
      .nullable(),
    complaints: list(20),
    vitals: z
      .record(z.string(), VITAL)
      .refine((v) =>
        Object.keys(v).every((k) =>
          (VITAL_KEYS as readonly string[]).includes(k),
        ),
      )
      .transform((v) => v as Partial<Record<VitalKey, z.output<typeof VITAL>>>),
    findings: list(30),
    tests: z
      .array(
        z.strictObject({
          name: TEXT,
          result: z.string().max(MASKED_MAX),
          text: TEXT,
          spans: SPANS,
        }),
      )
      .max(30),
    medications: list(20),
    history: list(30),
    allergies: list(30),
    negatives: list(30),
    question: ITEM.nullable(),
    unplaced: list(30),
  }),
  not_found: z.array(z.enum(NOT_FOUND_FIELDS)).max(NOT_FOUND_FIELDS.length),
  conflicts: z.array(z.enum(["age", "sex", "pregnancy"])).max(3),
  abbreviations: z.strictObject({
    expanded: z
      .array(z.strictObject({ text: TEXT, meaning: TEXT, span: ABBR_SPAN }))
      .max(500),
    unread: z
      .array(
        z.strictObject({
          text: TEXT,
          reason: z.enum(["unknown", "implausible"]),
          span: ABBR_SPAN,
        }),
      )
      .max(30),
    ambiguous: z
      .array(
        z.strictObject({
          text: TEXT,
          meanings: z.array(TEXT).min(2).max(10),
          span: ABBR_SPAN,
        }),
      )
      .max(30),
  }),
});

export type NotesExtract = z.output<typeof NOTES_OUT>;
export type NotesItem = NotesExtract["fields"]["complaints"][number];
export type NotesSpan = readonly [number, number];

/** Every span in the reply, wherever it sits. */
function allSpans(x: NotesExtract): NotesSpan[] {
  const f = x.fields;
  const out: NotesSpan[] = [];
  const add = (s: readonly NotesSpan[] | undefined) => s && out.push(...s);
  add(f.age?.spans);
  add(f.sex?.spans);
  add(f.pregnancy?.spans);
  add(f.question?.spans);
  for (const v of Object.values(f.vitals)) add(v?.spans);
  for (const l of [
    f.complaints,
    f.findings,
    f.tests,
    f.medications,
    f.history,
    f.allergies,
    f.negatives,
    f.unplaced,
  ])
    for (const i of l) add(i.spans);
  const a = x.abbreviations;
  for (const l of [a.expanded, a.unread, a.ambiguous])
    for (const i of l) out.push(i.span);
  return out;
}

/**
 * The reply, read strictly: one that doesn't match the schema, or has a span
 * past the end of `masked_notes` (counted in code points, as core counts
 * them), is null: never shown in part, never a guess.
 */
export function readNotes(raw: unknown): NotesExtract | null {
  const r = NOTES_OUT.safeParse(raw);
  if (!r.success) return null;
  const n = codePoints(r.data.masked_notes).length;
  return allSpans(r.data).every(([, end]) => end <= n) ? r.data : null;
}

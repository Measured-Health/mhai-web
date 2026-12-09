// Filling the consultation form from the fields read from a clinician's
// notes (core design 2026-12-08, §6). Only empty fields are filled; a field
// the clinician typed is never changed, and where the notes say something
// else the review says so. Values go where the answer path already reads
// them: vitals, examination, results and what is not present go into the
// clinical question, where the escalation checks read them in full (§6.2).
// Nothing here stores anything: the caller holds the result in memory.
import type { FormValues } from "../form-schema";
import {
  codePoints,
  VITAL_KEYS,
  type NotesExtract,
  type NotesField,
  type NotesItem,
  type NotesSpan,
  type VitalKey,
} from "../api/notes-schema";

/** The form fields the notes can fill. Priority and specialty never are. */
export type FilledField = "age" | "sex" | "symptoms" | "question" | "history";

/** The form's own limits on its long text (lib/form-schema.ts). */
export const QUESTION_MAX = 2000;
export const HISTORY_MAX = 2000;

export const FIELD_LABEL: Record<FilledField, string> = {
  age: "Age",
  sex: "Sex",
  symptoms: "Presenting symptoms",
  question: "Clinical question",
  history: "Medical history",
};

/** What each part of the notes is called on screen (never core's names). */
export const NOTES_FIELD_LABEL: Record<NotesField, string> = {
  age: "Age",
  sex: "Sex",
  pregnancy: "Pregnancy",
  complaints: "Presenting symptoms",
  vitals: "Vital signs",
  findings: "Examination",
  tests: "Results",
  medications: "Current medicines",
  history: "Past history",
  allergies: "Allergies",
  negatives: "Not present",
  question: "Clinical question",
};

const VITAL_LABEL: Record<VitalKey, string> = {
  temperature_c: "T",
  systolic_bp: "BP",
  diastolic_bp: "BP",
  heart_rate: "pulse",
  respiratory_rate: "RR",
  spo2: "SpO2",
  weight_kg: "weight",
  glucose_mg_dl: "glucose",
};

/** A value the form already had that the notes disagree with. */
export type Conflict = { field: FilledField; notes: string; form: string };

export interface Filled {
  values: FormValues;
  /** The fields the notes filled ("From your notes"). */
  filled: FilledField[];
  /** Each filled field's spans in `masked_notes`, for marking the notes. */
  spans: Partial<Record<FilledField, NotesSpan[]>>;
  /** Fields the form already had, where the notes said something else. */
  conflicts: Conflict[];
  /** Fields the form already had, so the notes' text for them wasn't added. */
  kept: FilledField[];
  /** The question or history would pass the form's limit: nothing was cut. */
  tooLong: FilledField[];
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** A complaint as one symptom: "Fever for 3 days (x3/7)", "Headache (HA)". */
export function symptomText(c: NotesItem): string {
  const d = c.duration;
  if (!d) return c.text;
  if (d.value !== null && d.unit !== null) {
    const said = `for ${plural(d.value, d.unit)}`;
    return d.text.trim().toLowerCase() === said
      ? `${c.text} ${said}`
      : `${c.text} ${said} (${d.text})`;
  }
  return `${c.text} (${d.text})`;
}

/** The age the form takes: whole years from 1 year; 0 under a year (§5.3). */
function formAge(a: NonNullable<NotesExtract["fields"]["age"]>): {
  value: string;
  underOne: boolean;
} {
  if (a.unit === "year")
    return { value: String(a.value), underOne: a.value < 1 };
  return { value: "0", underOne: true };
}

const join = (items: readonly { text: string }[]) =>
  items.map((i) => i.text).join("; ");

/** The vital signs as one line: "T 38.6 °C, BP 110/70, pulse 104". */
export function vitalsLine(v: NotesExtract["fields"]["vitals"]): string {
  const parts: string[] = [];
  for (const k of VITAL_KEYS) {
    const x = v[k];
    if (!x) continue;
    if (k === "systolic_bp") {
      const d = v.diastolic_bp;
      parts.push(d ? `BP ${x.raw}/${d.raw}` : `BP ${x.text}`);
      continue;
    }
    if (k === "diastolic_bp" && v.systolic_bp) continue;
    parts.push(`${VITAL_LABEL[k]} ${x.text}`);
  }
  return parts.join(", ");
}

/** The question with its labelled lines (§6.2), or "" when the notes have none of it. */
export function questionText(x: NotesExtract): string {
  const f = x.fields;
  const lines: string[] = [];
  if (f.question) lines.push(f.question.text);
  if (f.age && formAge(f.age).underOne) lines.push(`Age: ${f.age.text}`);
  const vitals = vitalsLine(f.vitals);
  if (vitals) lines.push(`Vital signs: ${vitals}`);
  if (f.findings.length) lines.push(`Examination: ${join(f.findings)}`);
  if (f.tests.length) lines.push(`Results: ${join(f.tests)}`);
  if (f.negatives.length) lines.push(`Not present: ${join(f.negatives)}`);
  if (f.unplaced.length) lines.push(`Other notes: ${join(f.unplaced)}`);
  return lines.join("\n");
}

/** The medical history as labelled lines (§6.2), or "". */
export function historyText(x: NotesExtract): string {
  const f = x.fields;
  const lines: string[] = [];
  if (f.pregnancy) {
    const p = f.pregnancy;
    lines.push(
      p.status === "pregnant"
        ? `Pregnancy: pregnant${p.gestation_weeks !== null ? `, ${plural(p.gestation_weeks, "week")}` : ""}`
        : "Pregnancy: not pregnant",
    );
  }
  if (f.history.length) lines.push(`Past history: ${join(f.history)}`);
  if (f.medications.length)
    lines.push(`Current medicines: ${join(f.medications)}`);
  if (f.allergies.length) lines.push(`Allergies: ${join(f.allergies)}`);
  return lines.join("\n");
}

const spansOf = (items: readonly { spans: NotesSpan[] }[]) =>
  items.flatMap((i) => i.spans);

/**
 * The form filled from the notes: only its empty fields. A typed age or
 * sex the notes disagree with is listed, never changed; typed symptoms,
 * question or history are kept as typed.
 */
export function fillForm(current: FormValues, x: NotesExtract): Filled {
  const f = x.fields;
  const values = { ...current };
  const filled: FilledField[] = [];
  const spans: Filled["spans"] = {};
  const conflicts: Conflict[] = [];
  const kept: FilledField[] = [];
  const tooLong: FilledField[] = [];

  if (f.age) {
    const age = formAge(f.age);
    if (current.age.trim() === "") {
      values.age = age.value;
      filled.push("age");
      spans.age = f.age.spans;
    } else if (current.age.trim() !== age.value)
      conflicts.push({
        field: "age",
        notes: f.age.unit === "year" ? plural(f.age.value, "year") : f.age.text,
        form: /^\d{1,3}$/.test(current.age.trim())
          ? plural(Number(current.age.trim()), "year")
          : current.age.trim(),
      });
  }
  if (f.sex) {
    if (current.sex === "") {
      values.sex = f.sex.value;
      filled.push("sex");
      spans.sex = f.sex.spans;
    } else if (current.sex !== f.sex.value)
      conflicts.push({ field: "sex", notes: f.sex.value, form: current.sex });
  }
  if (f.complaints.length) {
    if (current.symptoms.length === 0) {
      values.symptoms = f.complaints.map(symptomText);
      filled.push("symptoms");
      spans.symptoms = spansOf(f.complaints);
    } else kept.push("symptoms");
  }
  const question = questionText(x);
  if (question) {
    if (current.question.trim() === "") {
      values.question = question;
      filled.push("question");
      spans.question = [
        ...(f.question?.spans ?? []),
        ...(f.age && formAge(f.age).underOne ? f.age.spans : []),
        ...Object.values(f.vitals).flatMap((v) => v?.spans ?? []),
        ...spansOf(f.findings),
        ...spansOf(f.tests),
        ...spansOf(f.negatives),
        ...spansOf(f.unplaced),
      ];
      if (question.length > QUESTION_MAX) tooLong.push("question");
    } else kept.push("question");
  }
  const history = historyText(x);
  if (history) {
    if (current.history.trim() === "") {
      values.history = history;
      filled.push("history");
      spans.history = [
        ...(f.pregnancy?.spans ?? []),
        ...spansOf(f.history),
        ...spansOf(f.medications),
        ...spansOf(f.allergies),
      ];
      if (history.length > HISTORY_MAX) tooLong.push("history");
    } else kept.push("history");
  }
  return { values, filled, spans, conflicts, kept, tooLong };
}

/** A piece of the notes as read, marked when a field took it. */
export type NotesPiece = { text: string; marked: boolean; active: boolean };

/**
 * The notes as read, cut at every span boundary: by code points, as core's
 * spans count, never by UTF-16 indexes (an emoji or a combined letter
 * would shift every mark after it).
 */
export function notesPieces(
  masked: string,
  marked: readonly NotesSpan[],
  active: readonly NotesSpan[] = [],
): NotesPiece[] {
  const chars = codePoints(masked);
  const n = chars.length;
  const isMarked = new Uint8Array(n);
  const isActive = new Uint8Array(n);
  for (const [a, b] of marked)
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) isMarked[i] = 1;
  for (const [a, b] of active)
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) isActive[i] = 1;
  const out: NotesPiece[] = [];
  let start = 0;
  for (let i = 1; i <= n; i++) {
    if (
      i === n ||
      isMarked[i] !== isMarked[start] ||
      isActive[i] !== isActive[start]
    ) {
      out.push({
        text: chars.slice(start, i).join(""),
        marked: isMarked[start] === 1,
        active: isActive[start] === 1,
      });
      start = i;
    }
  }
  return out;
}

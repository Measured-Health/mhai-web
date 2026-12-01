// The unsent consultation kept server-side across a sign-out (core openapi
// 1.49.0, `GET`/`PUT`/`DELETE /me/draft`; core's
// docs/specs/2026-12-01-draft-autosave-design.md). Checked strictly on both
// sides of the BFF, with core's own limits. The draft is clinical free text
// and a patient reference: memory only in the browser (never storage, the
// URL, the title, a log or analytics).
import { z } from "zod";
import type { FormValues } from "../form-schema";
import { isPatientId } from "../patient-link";

/** The most characters in the question or the history (core: runes). */
export const DRAFT_TEXT_MAX = 4000;
export const DRAFT_SYMPTOMS_MAX = 20;
export const DRAFT_SYMPTOM_MAX = 200;
/** The largest PUT body core takes, in bytes. */
export const DRAFT_BODY_MAX = 16 * 1024;

/** Characters, as core counts them (code points, not UTF-16 units). */
const chars = (s: string) => Array.from(s).length;

// Control characters core refuses: every one but a line break or a tab in
// the question and history, and the line and paragraph separators.
const CONTROL_MULTI =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/;
const CONTROL_LINE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;

const text = (max: number) =>
  z
    .string()
    .refine((s) => chars(s) <= max && !CONTROL_MULTI.test(s), "invalid");

export const DRAFT_FIELDS = z.strictObject({
  age: z.string().regex(/^[0-9]{0,3}$/),
  sex: z.enum(["", "female", "male", "other", "unknown"]),
  urgency: z.enum(["", "routine", "urgent", "emergency"]),
  symptoms: z
    .array(
      z
        .string()
        .refine(
          (s) =>
            s.trim().length > 0 &&
            chars(s) <= DRAFT_SYMPTOM_MAX &&
            !CONTROL_LINE.test(s),
          "invalid",
        ),
    )
    .max(DRAFT_SYMPTOMS_MAX),
  question: text(DRAFT_TEXT_MAX),
  specialty: z.string().regex(/^(?:[A-Za-z][A-Za-z ]{0,39})?$/),
  history: text(DRAFT_TEXT_MAX),
});
export type DraftFields = z.output<typeof DRAFT_FIELDS>;

/** Nothing typed or chosen: never sent (core refuses it). */
export const isEmptyDraft = (f: DraftFields) =>
  f.age === "" &&
  f.sex === "" &&
  f.urgency === "" &&
  f.symptoms.length === 0 &&
  f.question.trim() === "" &&
  f.specialty === "" &&
  f.history.trim() === "";

/** The body the BFF forwards: `{fields, patient_id?}` and nothing else. */
export const DRAFT_IN = z
  .strictObject({
    fields: DRAFT_FIELDS,
    patient_id: z.string().refine(isPatientId).optional(),
  })
  .refine((d) => !isEmptyDraft(d.fields), "empty");
export type DraftIn = z.output<typeof DRAFT_IN>;

const TIME = z.string().min(1).max(40);

/** `GET me/draft`'s reply: exactly these keys, of these types. */
export const DRAFT_OUT = z.strictObject({
  draft: z
    .strictObject({
      fields: DRAFT_FIELDS,
      patient: z
        .strictObject({
          id: z.string().refine(isPatientId),
          full_name: z.string().max(200).nullable(),
          mrn: z.string().max(64).nullable(),
        })
        .nullable(),
      patient_removed: z.boolean(),
      saved_at: TIME,
      expires_at: TIME,
    })
    .nullable(),
});
export type DraftOut = z.output<typeof DRAFT_OUT>;

/** `PUT me/draft`'s reply. */
export const DRAFT_SAVED = z.strictObject({ saved_at: TIME, expires_at: TIME });

// Trims to at most `max` characters without splitting a character.
const clip = (s: string, max: number) =>
  chars(s) <= max ? s : Array.from(s).slice(0, max).join("");

/**
 * The form as a draft core takes: what core would refuse is trimmed or
 * dropped (an age that isn't 0–3 digits, control characters, text past the
 * limits), never sent as it is.
 */
export function toDraftFields(v: FormValues): DraftFields {
  const strip = (s: string, re: RegExp) =>
    s.replace(new RegExp(re.source, "g"), " ");
  return {
    age: /^[0-9]{0,3}$/.test(v.age.trim()) ? v.age.trim() : "",
    sex: v.sex,
    urgency: v.urgency,
    symptoms: v.symptoms
      .map((s) => clip(strip(s, CONTROL_LINE), DRAFT_SYMPTOM_MAX))
      .filter((s) => s.trim().length > 0)
      .slice(0, DRAFT_SYMPTOMS_MAX),
    question: clip(strip(v.question, CONTROL_MULTI), DRAFT_TEXT_MAX),
    specialty: /^(?:[A-Za-z][A-Za-z ]{0,39})?$/.test(v.specialty)
      ? v.specialty
      : "",
    history: clip(strip(v.history, CONTROL_MULTI), DRAFT_TEXT_MAX),
  };
}

/** A restored draft back into the form. */
export const fromDraftFields = (f: DraftFields): FormValues => ({
  age: f.age,
  sex: f.sex,
  urgency: f.urgency,
  symptoms: [...f.symptoms],
  question: f.question,
  specialty: f.specialty,
  history: f.history,
});

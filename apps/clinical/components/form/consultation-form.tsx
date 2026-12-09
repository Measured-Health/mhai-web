"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Send, UserRound, X } from "lucide-react";
import type { QueryCreateIn } from "@/lib/api/contract";
import type { NotesExtract, NotesSpan } from "@/lib/api/notes-schema";
import { emptyForm, validate, type FormValues } from "@/lib/form-schema";
import { fillForm, type FilledField } from "@/lib/notes/fill";
import { mrnLabel } from "@/lib/notifications/alert-view";
import type { PatientLink } from "@/lib/patient-link";
import { Button } from "@mhai/ui/button";
import { cn } from "@mhai/ui/cn";
import { ErrorSummary } from "./error-summary";
import { NotesPanel } from "./notes-panel";
import { PatientFinder } from "./patient-finder";
import { PriorityPicker } from "./priority-picker";
import { Segmented } from "./segmented";
import { SymptomInput } from "./symptom-input";

const LABELS: Record<keyof FormValues, string> = {
  age: "Age",
  sex: "Sex",
  urgency: "Priority",
  symptoms: "Presenting symptoms",
  question: "Clinical question",
  specialty: "Specialty area",
  history: "Medical history",
};
const STEP_OF: Record<keyof FormValues, 0 | 1 | 2> = {
  age: 0,
  sex: 0,
  urgency: 0,
  symptoms: 1,
  question: 1,
  specialty: 2,
  history: 2,
};
const shakeCleanup = new WeakMap<HTMLElement, () => void>();
const input =
  "w-full rounded-xl border bg-white px-3.5 py-2.5 text-[15px] outline-none transition-shadow duration-[var(--t-fast)] focus:border-mint focus:ring-4 focus:ring-mint/15";
const bad = "border-bad ring-4 ring-bad/10";
const CHECK_ERROR = "Tick this once you've checked the form against your notes";

function Field({
  id,
  label,
  required,
  error,
  children,
  hint,
  group,
  mark,
}: {
  group?: boolean;
  /** Filled from the clinician's notes and not edited since. */
  mark?: boolean;
  id: string;
  label: string;
  required?: boolean;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div id={`f-${id}`}>
      <label
        id={`l-${id}`}
        htmlFor={group ? undefined : id}
        className="mb-1.5 flex justify-between text-[12.5px] text-ink-2"
      >
        <span>
          {label}
          {mark && (
            <span className="ml-2 rounded-full bg-mint-wash px-2 py-0.5 text-[11px] font-semibold text-mint-deep">
              From your notes
            </span>
          )}
        </span>
        {required && (
          <span aria-hidden className="text-bad">
            *
          </span>
        )}
      </label>
      {children}
      {error && (
        <p
          id={`e-${id}`}
          className="mt-1.5 animate-[fadeUp_var(--t-fast)_var(--e-out)_both] text-[12.5px] text-bad"
        >
          ✕ {error}
        </p>
      )}
      {hint}
    </div>
  );
}

/**
 * "About patient": the patient the question is linked to, as the alert the
 * clinician started from showed them, or as "Find patient by MRN" found
 * them. Only MHAI's id for the patient is sent; the name and MRN stay on
 * this screen, in memory.
 */
function AboutPatient({
  patient,
  onClear,
}: {
  patient: PatientLink;
  onClear(): void;
}) {
  return (
    <div id="f-patient" className="mb-3.5">
      <p id="l-patient" className="mb-1.5 text-[12.5px] text-ink-2">
        About patient
      </p>
      <div
        role="group"
        aria-labelledby="l-patient"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-lilac-2 bg-mint-wash px-3.5 py-2"
      >
        <UserRound aria-hidden className="size-4 shrink-0 text-mint-deep" />
        <span className="font-semibold [overflow-wrap:anywhere]">
          {patient.name}
        </span>
        {!patient.kept && (
          <span className="font-mono text-[13px] text-ink-2 [overflow-wrap:anywhere]">
            <span className="text-ink-3">MRN </span>
            {mrnLabel(patient.mrn)}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          aria-label={`Remove ${patient.name} from this question`}
          onClick={onClear}
        >
          <X aria-hidden className="size-4" />
          Remove
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-ink-3">
        {patient.kept
          ? "Kept from before you were signed out. Their name and record number aren't kept with it: remove the patient and find them by MRN if you need to check who it is."
          : "The question is linked to this patient. Their name and record number aren't added to it."}
      </p>
    </div>
  );
}

export function ConsultationForm({
  initial = emptyForm,
  patient = null,
  onClearPatient,
  onFindPatient,
  onSubmit,
  onDirtyChange,
  onValuesChange,
  notesInput = false,
  onNotesOff,
}: {
  initial?: FormValues;
  /** The linked patient (from an alert or found by MRN); null if none. */
  patient?: PatientLink | null;
  onClearPatient?(): void;
  /** Offers "Find patient by MRN" while no patient is linked. */
  onFindPatient?(patient: PatientLink): void;
  onSubmit(q: QueryCreateIn): void;
  onDirtyChange?(dirty: boolean): void;
  /** Every change, for the server-side draft (memory only here). */
  onValuesChange?(values: FormValues): void;
  /**
   * Shows "Paste your clinical notes" (core 1.54.0): only when the person's
   * `features.notes_input` was on at sign-in. The notes stay in memory.
   */
  notesInput?: boolean;
  /** Core says it's off (404): the box goes for the rest of the sign-in. */
  onNotesOff?(): void;
}) {
  const [v, setV] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<
    Partial<Record<keyof FormValues, string>>
  >({});
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [moreOpen, setMoreOpen] = useState(Boolean(initial.history));
  const formRef = useRef<HTMLFormElement>(null);
  // Filled from the clinician's notes: the fields still marked "From your
  // notes" (until edited), each field's spans in the notes as read, and the
  // "I've checked" tick (null: the form wasn't filled from notes).
  const [marks, setMarks] = useState<ReadonlySet<FilledField>>(new Set());
  const [spans, setSpans] = useState<Partial<Record<FilledField, NotesSpan[]>>>(
    {},
  );
  const [checked, setChecked] = useState<boolean | null>(null);
  const [checkError, setCheckError] = useState(false);
  const [focused, setFocused] = useState<FilledField | null>(null);
  // The values now, for a fill that lands after the clinician typed more.
  const latest = useRef(v);
  useEffect(() => {
    latest.current = v;
  }, [v]);
  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => {
    setV((x) => ({ ...x, [k]: val }));
    setMarks((m) => {
      if (!m.has(k as FilledField)) return m;
      const next = new Set(m);
      next.delete(k as FilledField);
      return next;
    });
  };

  /** Fills only the empty fields; filling again clears the tick. */
  const fillFromNotes = (x: NotesExtract) => {
    const r = fillForm(latest.current, x);
    latest.current = r.values;
    setV(r.values);
    setMarks((m) => new Set([...m, ...r.filled]));
    setSpans(r.spans);
    setChecked(false);
    setCheckError(false);
    if (r.filled.includes("history")) setMoreOpen(true);
    return r;
  };

  useEffect(() => {
    onDirtyChange?.(JSON.stringify(v) !== JSON.stringify(emptyForm));
  }, [v, onDirtyChange]);
  useEffect(() => {
    onValuesChange?.(v);
  }, [v, onValuesChange]);

  const submit = () => {
    const r = validate(v);
    // Filled from notes: never sent until the clinician says they checked it.
    const unchecked = checked === false;
    setCheckError(unchecked);
    if (r.ok) {
      setErrors({});
      if (unchecked) {
        document.getElementById("notes-check")?.focus();
        return;
      }
      onSubmit(r.data);
      return;
    }
    const first = (Object.keys(LABELS) as (keyof FormValues)[]).find(
      (k) => r.errors[k],
    )!;
    focusField(first, r.errors);
    replayShake(Object.keys(r.errors) as (keyof FormValues)[]);
  };

  // Replays .shake-once on each invalid field's wrapper without remounting
  // anything (a key change would drop the focus focusField just set).
  const replayShake = (keys: (keyof FormValues)[]) => {
    for (const k of keys) {
      const el = formRef.current?.querySelector<HTMLElement>(`#f-${k}`);
      if (!el) continue;
      shakeCleanup.get(el)?.(); // drop the previous replay's listener and timer
      el.classList.remove("shake-once");
      void el.offsetWidth; // reflow so the animation restarts
      el.classList.add("shake-once");
      const clear = () => {
        el.classList.remove("shake-once");
        el.removeEventListener("animationend", onEnd);
        clearTimeout(timer);
      };
      const onEnd = (e: AnimationEvent) => {
        if (e.animationName === "shake") clear();
      };
      el.addEventListener("animationend", onEnd, { once: true });
      // Fallback if animationend never fires (reduced motion, hidden step).
      const timer = setTimeout(clear, 600);
      shakeCleanup.set(el, clear);
    }
  };

  // Reveal the field's step synchronously, then focus it. Without flushSync
  // the group would still be display:none (mobile) when focus() runs.
  const focusField = (
    k: keyof FormValues,
    nextErrors: Partial<Record<keyof FormValues, string>> = errors,
  ) => {
    flushSync(() => {
      setErrors(nextErrors);
      setStep(STEP_OF[k]);
      if (k === "history") setMoreOpen(true);
    });
    formRef.current
      ?.querySelector<HTMLElement>(
        `#${k}, #f-${k} [role=radio], #f-${k} button`,
      )
      ?.focus();
  };

  const group = (n: 0 | 1 | 2) =>
    cn(
      "border-t border-line py-[18px] first:border-t-0 first:pt-1",
      step !== n && "max-md:hidden",
    );

  return (
    <>
      {notesInput && onNotesOff && (
        <NotesPanel
          onFill={fillFromNotes}
          onOff={onNotesOff}
          active={focused ? (spans[focused] ?? []) : []}
        />
      )}
      <form
        ref={formRef}
        noValidate
        className="card-v3 px-5 py-5 md:px-6"
        onFocus={(e) => {
          // The field in focus marks its part of the notes.
          const f = (e.target as HTMLElement)
            .closest<HTMLElement>("[id^='f-']")
            ?.id.slice(2) as FilledField | undefined;
          setFocused(f && f in spans ? f : null);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            // Through the submit event, so a symptom committed in this same
            // keydown (SymptomInput, flushSync) is read from the fresh state.
            formRef.current?.requestSubmit();
          }
        }}
      >
        <div aria-hidden className="mb-3 flex gap-1.5 md:hidden">
          {[0, 1, 2].map((i) => (
            <i
              key={i}
              className={cn(
                "h-1 flex-1 rounded-full",
                i <= step ? "bg-mint" : "bg-lilac-2",
              )}
            />
          ))}
        </div>
        <ErrorSummary
          errors={errors}
          labels={LABELS}
          onSelect={(k) => focusField(k as keyof FormValues)}
        />

        <fieldset className={group(0)}>
          <legend className="mb-3 flex items-baseline gap-2.5">
            <span className="font-mono text-[11px] font-semibold text-mint">
              01
            </span>
            <b className="text-sm">Patient</b>
          </legend>
          {patient && onClearPatient && (
            <AboutPatient
              patient={patient}
              onClear={() => {
                onClearPatient();
                // The button is gone: the focus moves to the first field.
                formRef.current?.querySelector<HTMLElement>("#age")?.focus();
              }}
            />
          )}
          {!patient && onFindPatient && (
            <PatientFinder
              onFound={(p) => {
                flushSync(() => onFindPatient(p));
                // The box is gone: the focus moves to the patient's Remove.
                formRef.current
                  ?.querySelector<HTMLElement>("#f-patient button")
                  ?.focus();
              }}
            />
          )}
          <div className="grid grid-cols-[140px_1fr] gap-3.5 max-sm:grid-cols-1">
            <Field
              id="age"
              label="Age"
              required
              error={errors.age}
              mark={marks.has("age")}
            >
              <input
                id="age"
                inputMode="numeric"
                aria-invalid={errors.age ? true : undefined}
                aria-describedby={errors.age ? "e-age" : undefined}
                value={v.age}
                onChange={(e) => set("age", e.target.value)}
                className={cn(
                  input,
                  "font-mono tabular",
                  errors.age ? bad : "border-lilac-2",
                )}
              />
            </Field>
            <Field
              id="sex"
              label="Sex"
              required
              error={errors.sex}
              group
              mark={marks.has("sex")}
            >
              <Segmented
                name="sex"
                labelledBy="l-sex"
                invalid={Boolean(errors.sex)}
                describedBy={errors.sex ? "e-sex" : undefined}
                value={v.sex}
                onChange={(x) => set("sex", x)}
                options={[
                  { value: "male", label: "Male" },
                  { value: "female", label: "Female" },
                  { value: "other", label: "Other" },
                  { value: "unknown", label: "Unknown" },
                ]}
              />
            </Field>
          </div>
          <div className="mt-3.5">
            <Field
              id="urgency"
              label="Priority"
              required
              error={errors.urgency}
              group
            >
              <PriorityPicker
                invalid={Boolean(errors.urgency)}
                describedBy={errors.urgency ? "e-urgency" : undefined}
                value={v.urgency}
                onChange={(x) => set("urgency", x)}
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className={group(1)}>
          <legend className="mb-3 flex items-baseline gap-2.5">
            <span className="font-mono text-[11px] font-semibold text-mint">
              02
            </span>
            <b className="text-sm">Presentation</b>
          </legend>
          <Field
            id="symptoms"
            label="Presenting symptoms"
            required
            error={errors.symptoms}
            mark={marks.has("symptoms")}
          >
            <SymptomInput
              id="symptoms"
              value={v.symptoms}
              onChange={(x) => set("symptoms", x)}
              invalid={Boolean(errors.symptoms)}
              describedBy={errors.symptoms ? "e-symptoms" : undefined}
            />
          </Field>
          <div className="mt-3.5">
            <Field
              id="question"
              label="Clinical question"
              required
              error={errors.question}
              mark={marks.has("question")}
              hint={
                <p className="mt-1.5 flex justify-between text-xs text-ink-3">
                  <span>
                    Tip: include vitals, duration and relevant history.
                  </span>
                  <span
                    className={cn(
                      "font-mono tabular",
                      v.question.length > 2000 && "font-semibold text-bad",
                    )}
                  >
                    {v.question.length} / 2000
                  </span>
                </p>
              }
            >
              <textarea
                id="question"
                rows={5}
                aria-invalid={errors.question ? true : undefined}
                aria-describedby={errors.question ? "e-question" : undefined}
                value={v.question}
                onChange={(e) => set("question", e.target.value)}
                className={cn(
                  input,
                  "min-h-28 leading-relaxed",
                  errors.question ? bad : "border-lilac-2",
                )}
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className={group(2)}>
          <legend className="mb-3 flex items-baseline gap-2.5">
            <span className="font-mono text-[11px] font-semibold text-mint">
              03
            </span>
            <b className="text-sm">Optional</b>
          </legend>
          <div className="grid grid-cols-2 gap-3.5 max-sm:grid-cols-1">
            <Field id="specialty" label="Specialty area">
              <select
                id="specialty"
                value={v.specialty}
                onChange={(e) => set("specialty", e.target.value)}
                className={cn(input, "border-lilac-2")}
              >
                <option value="">Let the system decide</option>
                <option>Diagnosis</option>
                <option>Emergency</option>
              </select>
            </Field>
            <div className="self-end">
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((o) => !o)}
                className={cn(input, "border-lilac-2 text-left text-ink-2")}
              >
                {moreOpen ? "−" : "＋"} Additional context (medical history)
              </button>
            </div>
          </div>
          {moreOpen && (
            <div className="mt-3.5">
              <Field
                id="history"
                label="Medical history"
                error={errors.history}
                mark={marks.has("history")}
              >
                <textarea
                  id="history"
                  rows={3}
                  aria-invalid={errors.history ? true : undefined}
                  aria-describedby={errors.history ? "e-history" : undefined}
                  value={v.history}
                  onChange={(e) => set("history", e.target.value)}
                  className={cn(input, "border-lilac-2")}
                />
              </Field>
            </div>
          )}
        </fieldset>

        {checked !== null && (
          <div id="f-notes-check" className="border-t border-line pt-4">
            <label className="flex items-start gap-2.5 text-[13.5px]">
              <input
                id="notes-check"
                type="checkbox"
                checked={checked}
                aria-invalid={checkError ? true : undefined}
                aria-describedby={checkError ? "e-notes-check" : undefined}
                onChange={(e) => {
                  setChecked(e.target.checked);
                  if (e.target.checked) setCheckError(false);
                }}
                className="mt-0.5 size-4 accent-mint-deep"
              />
              <span>I&apos;ve checked these details against my notes</span>
            </label>
            {checkError && (
              <p id="e-notes-check" className="mt-1.5 text-[12.5px] text-bad">
                ✕ {CHECK_ERROR}
              </p>
            )}
          </div>
        )}
        <div className="flex items-center gap-3 pt-4">
          {step > 0 && (
            <Button
              type="button"
              variant="ghost"
              className="md:hidden"
              onClick={() => setStep((s) => (s - 1) as 0 | 1)}
            >
              ←
            </Button>
          )}
          {step < 2 && (
            <Button
              type="button"
              className="flex-1 md:hidden"
              onClick={() => setStep((s) => (s + 1) as 1 | 2)}
            >
              Next
            </Button>
          )}
          <Button type="submit" className={cn(step < 2 && "max-md:hidden")}>
            <Send aria-hidden className="size-4" />
            Analyse
            <kbd className="ml-1 rounded border border-white/40 px-1.5 font-mono text-[10.5px] max-md:hidden">
              ⌘ ↵
            </kbd>
          </Button>
          <span className="text-[12.5px] text-ink-3 max-md:hidden">
            Patient details are masked before analysis.
          </span>
        </div>
      </form>
    </>
  );
}

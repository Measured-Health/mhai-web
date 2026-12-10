// Fail-closed readers for interactive consultations (core OpenAPI 1.51.0;
// design docs/specs/2026-12-01-interactive-consultations-design.md §6.5).
// Like result-view.ts and activity.ts: only the exact shapes core sends are
// read. An unknown turn kind is not shown; an unknown outcome or input type
// shows nothing of that turn but a plain "can't be shown" line; an unknown
// thread state reads as closed; a reply whose frame doesn't fit is null
// ("couldn't load"). Nothing here ever shows text a model wrote: a request
// for details is shown only in the catalogue's own wording.

export type TurnKind = "question" | "follow_up" | "clarification";
export type TurnStatus = "queued" | "processing" | "completed" | "failed";
export type TurnOutcome = "answer" | "needs_info" | "unknown" | null;
export type ThreadState = "open" | "busy" | "closed";
export type ClosedReason =
  | "follow_up_limit"
  | "clarify_limit"
  | "expired"
  | "red_flag"
  | "route_unsupported"
  | "turned_off"
  | "patient_unavailable"
  | "details_changed"
  | "text_deleted"
  | "unknown";

export interface Choice {
  value: string;
  label: string;
}
export interface ChoiceExtra {
  when: string;
  key: string;
  label: string;
  min: number;
  max: number;
  required: boolean;
}
export type AgeUnit = "days" | "months" | "years";
export type FieldSpec =
  | {
      key: string;
      label: string;
      kind: "number";
      unit: string;
      min: number;
      max: number;
      step: number | null;
    }
  | { key: string; label: string; kind: "choice"; choices: Choice[] };

export type ClarInput =
  | {
      type: "number";
      unit: string;
      min: number;
      max: number;
      step: number | null;
    }
  | { type: "age"; units: { unit: AgeUnit; min: number; max: number }[] }
  | { type: "choice"; choices: Choice[]; extra: ChoiceExtra | null }
  | { type: "checklist"; choices: Choice[]; none: Choice }
  | { type: "fields"; fields: FieldSpec[]; minFilled: number };

export interface ClarItem {
  code: string;
  label: string;
  reason: string;
  input: ClarInput;
}

export interface Clarification {
  id: string;
  /** Null when any requested item can't be read: the form isn't shown. */
  items: ClarItem[] | null;
  answered: boolean;
  rating: "needed" | "not_needed" | null;
}

export interface Turn {
  queryId: string;
  turnNo: number;
  kind: TurnKind;
  status: TurnStatus;
  outcome: TurnOutcome;
  /** The clinician's own words; empty for a clarification turn. */
  question: string;
  /** A clarification turn's values, in the catalogue's wording. */
  added: { code: string; label: string; text: string }[];
  /** Codes the clinician answered "Not available". */
  unavailable: string[];
  decision: "PASS" | "REGENERATE" | "ESCALATE" | null;
  redFlag: boolean;
  clarification: Clarification | null;
  createdAt: number;
  /**
   * Core 1.55.0: the turn's text was deleted 24 hours after its answer;
   * its question and details are then empty.
   */
  textPurged: boolean;
}

export interface Thread {
  threadId: string;
  closesAt: number;
  state: ThreadState;
  /** Set only when closed; `unknown` for a reason this app doesn't know. */
  closedReason: ClosedReason | null;
  followUpsLeft: number;
  clarificationsLeft: number;
  maxQuestion: number;
  /**
   * Core 1.53.0: the clinician's questions an hour (the hospital's
   * setting), or null when core didn't say. Only for the refusal's words.
   */
  turnsPerHour: number | null;
  turns: Turn[];
  /**
   * Turns core sent that this app couldn't read, or a gap in the turn
   * numbers: the thread on screen is not the whole consultation. Print
   * refuses and the screen says later questions couldn't be loaded.
   */
  incomplete: boolean;
}

const MAX_TURNS = 21;
const MAX_ITEMS = 3;
const MAX_CHOICES = 20;
const MAX_FIELDS = 12;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const CODE = /^[a-z][a-z0-9_]{1,40}$/;
const KEY = /^[a-z][a-z0-9_]{0,40}$/;
const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

const TURN_KINDS: ReadonlySet<string> = new Set([
  "question",
  "follow_up",
  "clarification",
]);
const STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "processing",
  "completed",
  "failed",
]);
const STATES: ReadonlySet<string> = new Set(["open", "busy", "closed"]);
const REASONS: ReadonlySet<string> = new Set([
  "follow_up_limit",
  "clarify_limit",
  "expired",
  "red_flag",
  "route_unsupported",
  "turned_off",
  "patient_unavailable",
  "details_changed",
  "text_deleted",
]);
const DECISIONS: ReadonlySet<string> = new Set([
  "PASS",
  "REGENERATE",
  "ESCALATE",
]);
const AGE_UNITS: ReadonlySet<string> = new Set(["days", "months", "years"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v);
const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" && v.length <= max ? v : null;
const instant = (v: unknown): number | null => {
  if (typeof v !== "string" || !INSTANT.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

function readChoices(v: unknown): Choice[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_CHOICES)
    return null;
  const out: Choice[] = [];
  const seen = new Set<string>();
  for (const c of v) {
    if (!isObj(c)) return null;
    const label = str(c.label, 80);
    if (
      typeof c.value !== "string" ||
      !KEY.test(c.value) ||
      seen.has(c.value) ||
      !label
    )
      return null;
    seen.add(c.value);
    out.push({ value: c.value, label });
  }
  return out;
}

const bounds = (min: unknown, max: unknown) =>
  isNum(min) && isNum(max) && min <= max;
const step = (v: unknown): number | null | false =>
  v === undefined || v === null ? null : isNum(v) && v > 0 ? v : false;
const unit = (v: unknown): string | null =>
  v === undefined || v === null
    ? ""
    : typeof v === "string" && v.length <= 16
      ? v
      : null;

/** A catalogue `input`, or null when it isn't one this app can render. */
export function readInput(v: unknown): ClarInput | null {
  if (!isObj(v)) return null;
  switch (v.type) {
    case "number": {
      const u = unit(v.unit);
      const s = step(v.step);
      if (!bounds(v.min, v.max) || u === null || s === false) return null;
      return {
        type: "number",
        unit: u,
        min: v.min as number,
        max: v.max as number,
        step: s,
      };
    }
    case "age": {
      if (!Array.isArray(v.units) || v.units.length === 0 || v.units.length > 3)
        return null;
      const units: { unit: AgeUnit; min: number; max: number }[] = [];
      for (const u of v.units) {
        if (
          !isObj(u) ||
          typeof u.unit !== "string" ||
          !AGE_UNITS.has(u.unit) ||
          !bounds(u.min, u.max) ||
          (u.min as number) < 0 ||
          units.some((x) => x.unit === u.unit)
        )
          return null;
        units.push({
          unit: u.unit as AgeUnit,
          min: u.min as number,
          max: u.max as number,
        });
      }
      return { type: "age", units };
    }
    case "choice": {
      const choices = readChoices(v.choices);
      if (!choices) return null;
      let extra: ChoiceExtra | null = null;
      if (v.extra !== undefined && v.extra !== null) {
        const x = v.extra;
        if (
          !isObj(x) ||
          typeof x.when !== "string" ||
          !choices.some((c) => c.value === x.when) ||
          typeof x.key !== "string" ||
          !KEY.test(x.key) ||
          x.key === "value" ||
          !str(x.label, 80) ||
          !bounds(x.min, x.max) ||
          (x.required !== undefined && typeof x.required !== "boolean")
        )
          return null;
        extra = {
          when: x.when,
          key: x.key,
          label: x.label as string,
          min: x.min as number,
          max: x.max as number,
          required: x.required === true,
        };
      }
      return { type: "choice", choices, extra };
    }
    case "checklist": {
      const choices = readChoices(v.choices);
      const none = readChoices([v.none])?.[0];
      if (!choices || !none || choices.some((c) => c.value === none.value))
        return null;
      return { type: "checklist", choices, none };
    }
    case "fields": {
      if (
        !Array.isArray(v.fields) ||
        v.fields.length === 0 ||
        v.fields.length > MAX_FIELDS
      )
        return null;
      const fields: FieldSpec[] = [];
      for (const f of v.fields) {
        if (!isObj(f)) return null;
        const label = str(f.label, 80);
        if (typeof f.key !== "string" || !KEY.test(f.key) || !label)
          return null;
        if (fields.some((x) => x.key === f.key)) return null;
        if (f.choices !== undefined && f.choices !== null) {
          const choices = readChoices(f.choices);
          if (!choices || f.min !== undefined) return null;
          fields.push({ key: f.key, label, kind: "choice", choices });
        } else {
          const u = unit(f.unit);
          const s = step(f.step);
          if (!bounds(f.min, f.max) || u === null || s === false) return null;
          fields.push({
            key: f.key,
            label,
            kind: "number",
            unit: u,
            min: f.min as number,
            max: f.max as number,
            step: s,
          });
        }
      }
      if (
        !isInt(v.min_filled) ||
        v.min_filled < 1 ||
        v.min_filled > fields.length
      )
        return null;
      return { type: "fields", fields, minFilled: v.min_filled };
    }
    default:
      return null;
  }
}

function readItem(v: unknown): ClarItem | null {
  if (!isObj(v)) return null;
  const label = str(v.label, 80);
  const reason = str(v.reason, 200);
  const input = readInput(v.input);
  if (
    typeof v.code !== "string" ||
    !CODE.test(v.code) ||
    !label ||
    !reason ||
    !input
  )
    return null;
  return { code: v.code, label, reason, input };
}

function readClarification(v: unknown): Clarification | null {
  if (!isObj(v)) return null;
  if (
    typeof v.id !== "string" ||
    !ID.test(v.id) ||
    typeof v.answered !== "boolean"
  )
    return null;
  const rating =
    v.rating === "needed" || v.rating === "not_needed" ? v.rating : null;
  let items: ClarItem[] | null = null;
  if (
    Array.isArray(v.codes) &&
    v.codes.length >= 1 &&
    v.codes.length <= MAX_ITEMS
  ) {
    const read = v.codes.map(readItem);
    const codes = new Set(read.map((i) => i?.code));
    // One unreadable or repeated item and the form can't be answered
    // exactly: show none of it.
    if (
      read.every((i): i is ClarItem => i !== null) &&
      codes.size === read.length
    )
      items = read;
  }
  return { id: v.id, items, answered: v.answered, rating };
}

function readTurn(v: unknown): Turn | null {
  if (!isObj(v)) return null;
  if (typeof v.query_id !== "string" || !ID.test(v.query_id)) return null;
  if (!isInt(v.turn_no) || v.turn_no < 0 || v.turn_no > 20) return null;
  // An unknown kind is not shown.
  if (typeof v.turn_kind !== "string" || !TURN_KINDS.has(v.turn_kind))
    return null;
  const createdAt = instant(v.created_at);
  if (createdAt === null) return null;
  const kind = v.turn_kind as TurnKind;
  // A status this app doesn't know is the failed view, never "analysing".
  const status = (
    typeof v.status === "string" && STATUSES.has(v.status) ? v.status : "failed"
  ) as TurnStatus;
  const outcome: TurnOutcome =
    status !== "completed"
      ? null
      : v.outcome === "answer" || v.outcome === "needs_info"
        ? v.outcome
        : "unknown";
  const question =
    kind === "clarification"
      ? ""
      : typeof v.question === "string" && v.question.length <= 4000
        ? v.question
        : "";
  const added: Turn["added"] = [];
  if (kind === "clarification" && Array.isArray(v.added))
    for (const a of v.added.slice(0, MAX_ITEMS)) {
      if (!isObj(a)) continue;
      const label = str(a.label, 80);
      const text = str(a.text, 300);
      if (typeof a.code === "string" && CODE.test(a.code) && label && text)
        added.push({ code: a.code, label, text });
    }
  const unavailable =
    kind === "clarification" && Array.isArray(v.unavailable)
      ? v.unavailable
          .slice(0, MAX_ITEMS)
          .filter((c): c is string => typeof c === "string" && CODE.test(c))
      : [];
  const decision =
    outcome === "answer" &&
    typeof v.decision === "string" &&
    DECISIONS.has(v.decision)
      ? (v.decision as Turn["decision"])
      : null;
  return {
    queryId: v.query_id,
    turnNo: v.turn_no,
    kind,
    status,
    outcome,
    question,
    added,
    unavailable,
    decision,
    redFlag: outcome === "answer" && v.red_flag === true,
    clarification:
      outcome === "needs_info" ? readClarification(v.clarification) : null,
    createdAt,
    textPurged: v.text_purged === true,
  };
}

/** `GET /queries/{id}/thread`, or null when its frame can't be read. */
export function readThread(raw: unknown): Thread | null {
  if (!isObj(raw)) return null;
  if (typeof raw.thread_id !== "string" || !ID.test(raw.thread_id)) return null;
  const closesAt = instant(raw.closes_at);
  if (closesAt === null) return null;
  for (const n of [raw.follow_ups_left, raw.clarifications_left])
    if (!isInt(n) || n < 0 || n > 20) return null;
  if (!isObj(raw.limits)) return null;
  const maxQ = raw.limits.max_question;
  if (
    !Array.isArray(raw.turns) ||
    raw.turns.length === 0 ||
    raw.turns.length > MAX_TURNS
  )
    return null;
  const turns: Turn[] = [];
  let last = -1;
  for (const t of raw.turns) {
    // Turn numbers must rise; anything out of order fails the whole thread.
    if (!isObj(t) || !isInt(t.turn_no) || t.turn_no <= last) return null;
    last = t.turn_no;
    const read = readTurn(t);
    if (read) turns.push(read);
  }
  // Turn numbers run 0, 1, 2...: a turn left out, or one this app couldn't
  // read, means the consultation shown is not the whole consultation.
  const incomplete =
    turns.length !== raw.turns.length || turns.some((t, i) => t.turnNo !== i);
  const root = turns[0];
  if (
    !root ||
    root.turnNo !== 0 ||
    root.kind !== "question" ||
    root.queryId !== raw.thread_id
  )
    return null;
  // An unknown state reads as closed: nothing new can be sent.
  const state: ThreadState =
    typeof raw.state === "string" && STATES.has(raw.state)
      ? (raw.state as ThreadState)
      : "closed";
  const closedReason: ClosedReason | null =
    state !== "closed"
      ? null
      : typeof raw.closed_reason === "string" && REASONS.has(raw.closed_reason)
        ? (raw.closed_reason as ClosedReason)
        : "unknown";
  return {
    threadId: raw.thread_id,
    closesAt,
    state,
    closedReason,
    followUpsLeft: raw.follow_ups_left as number,
    clarificationsLeft: raw.clarifications_left as number,
    // Fixed at 1,000 by the design; never more than that here.
    maxQuestion: isInt(maxQ) && maxQ >= 3 && maxQ <= 1000 ? maxQ : 1000,
    turnsPerHour:
      isInt(raw.limits.turns_per_hour) &&
      raw.limits.turns_per_hour >= 1 &&
      raw.limits.turns_per_hour <= 1000
        ? raw.limits.turns_per_hour
        : null,
    turns,
    incomplete,
  };
}

/**
 * The thread fields of `GET /queries/{id}` (core 1.51.0). An older core
 * sends none: an answer, as before. An outcome this app doesn't know is
 * `unknown`: the failed view, never a result fetch.
 */
export function readOutcome(status: unknown, raw: unknown): TurnOutcome {
  if (status !== "completed") return null;
  if (raw === undefined || raw === null || raw === "answer") return "answer";
  return raw === "needs_info" ? "needs_info" : "unknown";
}

export interface EarlierTurn {
  turnNo: number;
  kind: TurnKind;
  maskedQuestion: string | null;
}

/**
 * A correction's `consultation.earlier_turns` (core 1.51.0): the masked
 * turns before the corrected one. Anything malformed is left out; never
 * more than the turns before `turnNo`.
 */
export function readEarlierTurns(raw: unknown, turnNo: unknown): EarlierTurn[] {
  if (!Array.isArray(raw) || !isInt(turnNo) || turnNo < 1) return [];
  const out: EarlierTurn[] = [];
  for (const e of raw.slice(0, MAX_TURNS)) {
    if (!isObj(e) || !isInt(e.turn_no) || e.turn_no < 0 || e.turn_no >= turnNo)
      continue;
    if (typeof e.turn_kind !== "string" || !TURN_KINDS.has(e.turn_kind))
      continue;
    if (out.some((x) => x.turnNo === e.turn_no)) continue;
    const q =
      typeof e.masked_question === "string" && e.masked_question.length <= 8000
        ? e.masked_question
        : null;
    out.push({
      turnNo: e.turn_no,
      kind: e.turn_kind as TurnKind,
      maskedQuestion: q,
    });
  }
  return out.sort((a, b) => a.turnNo - b.turnNo);
}

/** A turn's kind for the reviewer, in plain words. */
export const TURN_KIND_LABEL: Record<TurnKind, string> = {
  question: "First question",
  follow_up: "Follow-up",
  clarification: "Details added",
};

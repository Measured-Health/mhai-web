import type { MhaiClient } from "./client";
import type {
  Activity,
  CorrectionConsultationOut,
  CorrectionOriginalOut,
  QueryCreateIn,
  Stage,
} from "./contract";
import { ApiError } from "./errors";
import { FIXTURES } from "./fixtures";
import { MOCK_ACTIVE_PATIENT_IDS } from "./mock-alerts";
import { isPatientId } from "../patient-link";
import { createMockCorrections } from "./mock-corrections";
import {
  CATALOGUE_ITEMS,
  CATALOGUE_VERSION,
  type CatalogueCode,
} from "./clarify-fixtures";
import type { ClarificationValue } from "./thread-contract";

type Scenario = keyof typeof FIXTURES | "failed";
const ORDER: Stage[] = [
  "pii_masking",
  "retrieval",
  "generation",
  "nli_verification",
  "hga_verification",
  "decision",
];

// Core 1.50.0's live activity for each mock step (none while queued).
const MOCK_ACTIVITY: (Activity | null)[] = [
  null,
  { step: "finding_passages", done: null, total: null },
  { step: "writing", done: null, total: null },
  { step: "checking_claims", done: 2, total: 5 },
  { step: "checking_claims", done: 5, total: 5 },
  { step: "finishing", done: null, total: null },
];

// Whole words only, so everyday clinical wording ("heart failure", "review
// his medications") gets the normal demo result.
const has = (t: string, ...words: string[]) =>
  words.some((w) => new RegExp(`\\b${w}\\b`, "i").test(t));

export function pickScenario(q: QueryCreateIn): Scenario {
  return scenarioFor(q.clinical_question);
}

function scenarioFor(t: string): Scenario {
  if (has(t, "fail")) return "failed";
  if (has(t, "potassium", "bleeding")) return "review";
  if (has(t, "fever", "dengue")) return "caution";
  return "high";
}

const NO_ORIGINAL: CorrectionOriginalOut = {
  decision: "PASS",
  degraded: false,
  diagnosis: null,
  icd10_code: null,
  response_text: "",
  citations: [],
};
const NO_CONSULTATION: CorrectionConsultationOut = {
  age: 0,
  sex: "unknown",
  symptoms: [],
  clinical_question: "",
  urgency: "routine",
  specialty: null,
};

function originalFor(s: Scenario | undefined): CorrectionOriginalOut {
  if (!s || s === "failed") return NO_ORIGINAL;
  const r = FIXTURES[s];
  return {
    decision: r.decision,
    degraded: r.degraded,
    diagnosis: r.diagnosis,
    icd10_code: r.icd10_code,
    response_text: r.response_text,
    citations: r.citations.map(({ source_title, claim_text, action }) => ({
      source_title,
      claim_text,
      action,
    })),
  };
}

const consultationFor = (
  q: QueryCreateIn | undefined,
): CorrectionConsultationOut =>
  q
    ? {
        age: q.patient_data.age,
        sex: q.patient_data.sex,
        symptoms: [...q.patient_data.symptoms],
        clinical_question: q.clinical_question,
        urgency: q.urgency,
        specialty: q.specialty ?? null,
      }
    : NO_CONSULTATION;

export function createMockClient({
  stepMs = 1500,
  now = () => Date.now(),
  decideAfterMs,
}: {
  stepMs?: number;
  now?: () => number;
  decideAfterMs?: number;
} = {}): MhaiClient {
  // In memory only: never persisted (CONTRIBUTING: no PHI in browser storage).
  const jobs = new Map<string, Job>();
  const corrections = createMockCorrections({ now, decideAfterMs });
  let n = 0;
  return {
    async createQuery(q) {
      // Core 1.22.0's rules for a linked patient: malformed is 422; anyone
      // but an active patient of this hospital is 404, the same for each.
      if (q.patient_id !== undefined) {
        if (!isPatientId(q.patient_id))
          throw new ApiError(422, "validation_failed");
        if (!MOCK_ACTIVE_PATIENT_IDS.has(q.patient_id))
          throw new ApiError(404, "not_found");
      }
      const id = `mock-${++n}-${Math.random().toString(36).slice(2, 8)}`;
      jobs.set(id, {
        started: now(),
        scenario: pickScenario(q),
        q,
        thread: id,
        turnNo: 0,
        kind: "question",
        question: q.clinical_question,
        asks: asksFor(q.clinical_question, []),
      });
      return { query_id: id };
    },
    async getStatus(id) {
      const j = jobs.get(id);
      if (!j) throw new Error("not_found");
      const i = Math.floor((now() - j.started) / stepMs);
      if (j.scenario === "failed" && i >= 3) {
        return {
          query_id: id,
          status: "failed",
          progress: 0.5,
          current_stage: null,
          error_code: "pipeline_timeout",
        };
      }
      const turn = {
        thread_id: j.thread,
        turn_no: j.turnNo,
        turn_kind: j.kind,
      };
      // A guard clarification comes back in seconds (design §7.5).
      if (j.asks.length > 0 && i >= 1)
        return {
          query_id: id,
          status: "completed",
          progress: 1,
          current_stage: null,
          ...turn,
          outcome: "needs_info",
        };
      if (i >= ORDER.length)
        return {
          query_id: id,
          status: "completed",
          progress: 1,
          current_stage: null,
          ...turn,
          outcome: "answer",
        };
      return {
        query_id: id,
        status: i === 0 ? "queued" : "processing",
        progress: i / ORDER.length,
        current_stage: ORDER[i],
        activity: MOCK_ACTIVITY[i],
        queue_ahead: i === 0 ? 0 : null,
        ...turn,
      };
    },
    async getResult(id) {
      const j = jobs.get(id);
      // Asked for details: no result (core 1.51.0).
      if (j && j.asks.length > 0) throw new ApiError(404, "not_found");
      if (
        !j ||
        j.scenario === "failed" ||
        now() - j.started < stepMs * ORDER.length
      )
        throw new Error("result_not_ready");
      const r = { ...structuredClone(FIXTURES[j.scenario]), query_id: id };
      // The thread's red-flag escalation (threadOut) says why (core 1.53.0).
      if (j.scenario === "review" && has(j.question, "bleeding"))
        r.escalation_reasons = ["red_flag"];
      return r;
    },
    async sendFeedback(f) {
      if (f.action === "validate") {
        corrections.recordAgreement();
        return { status: "recorded" };
      }
      const job = jobs.get(f.query_id);
      return {
        status: "pending_review",
        correction_id: corrections.addMine(
          f.query_id,
          f,
          originalFor(job?.scenario),
          consultationFor(job?.q),
        ),
      };
    },
    async getReadiness() {
      return { ok: true, degraded_services: [] };
    },
    listPendingCorrections: () => corrections.listPending(),
    listMyCorrections: () => corrections.listMine(),
    listMyReviews: () => corrections.listReviewed(),
    approveCorrection: (id) => corrections.approve(id),
    rejectCorrection: (id, r) => corrections.reject(id, r),
    withdrawCorrection: (id) => corrections.withdraw(id),
    getMyFeedbackStats: () => corrections.stats(),
    async getThread(id) {
      const root = jobs.get(jobs.get(id)?.thread ?? "");
      if (!root) throw new ApiError(404, "not_found");
      return threadOut(root.thread);
    },
    async createTurn(rootId, t) {
      const root = jobs.get(jobs.get(rootId)?.thread ?? "");
      if (!root) throw new ApiError(404, "not_found");
      const th = threadOut(root.thread);
      if (th.state === "busy") throw new ApiError(409, "thread_busy");
      if (th.state === "closed") throw new ApiError(409, "thread_closed");
      const turns = turnsOf(root.thread);
      const latest = turns[turns.length - 1]!;
      const id = `mock-${++n}-${Math.random().toString(36).slice(2, 8)}`;
      const base = {
        started: now(),
        q: root.q,
        thread: root.thread,
        turnNo: latest.turnNo + 1,
      };
      if (t.kind === "follow_up") {
        if (th.follow_ups_left < 1) throw new ApiError(409, "thread_closed");
        const answered = answeredCodes(root.thread);
        jobs.set(id, {
          ...base,
          kind: "follow_up",
          scenario: scenarioFor(t.question),
          question: t.question,
          asks: asksFor(t.question, answered),
        });
      } else {
        const open =
          latest.asks.length > 0 && !latest.answeredBy ? latest : null;
        const given = [...Object.keys(t.answers), ...t.unavailable];
        if (
          !open ||
          open.clarId !== t.clarification_id ||
          given.length !== open.asks.length ||
          new Set(given).size !== given.length ||
          !open.asks.every((c) => given.includes(c))
        )
          throw new ApiError(422, "clarification_mismatch");
        open.answeredBy = id;
        // The waiting question is answered with the details added.
        jobs.set(id, {
          ...base,
          kind: "clarification",
          scenario:
            open.kind === "question"
              ? root.scenario
              : scenarioFor(open.question),
          question: "[details added]",
          asks: [],
          answers: t.answers,
          unavailable: t.unavailable,
          parentAsks: open.asks,
        });
      }
      return {
        query_id: id,
        thread_id: root.thread,
        turn_no: base.turnNo,
        status: "queued",
      };
    },
    async rateClarification(id, rating) {
      const j = [...jobs.values()].find((x) => x.clarId === id);
      if (!j) throw new ApiError(404, "not_found");
      j.rating = rating;
    },
  };

  function turnsOf(thread: string): Job[] {
    return [...jobs.values()]
      .filter((j) => j.thread === thread)
      .sort((a, b) => a.turnNo - b.turnNo);
  }

  function answeredCodes(thread: string): string[] {
    return turnsOf(thread).flatMap((j) => (j.answeredBy ? j.asks : []));
  }

  /** The asked-for details of a needs-info turn, given a clarification id. */
  function asksFor(text: string, answered: string[]): CatalogueCode[] {
    const want: CatalogueCode[] = has(text, "dose", "dosing")
      ? ["weight_kg", "danger_signs_child"]
      : has(text, "pregnant", "pregnancy")
        ? ["pregnancy_status"]
        : [];
    return want.filter((c) => !answered.includes(c));
  }

  function threadOut(thread: string) {
    const turns = turnsOf(thread);
    const root = turns[0]!;
    const latest = turns[turns.length - 1]!;
    const closesAt = root.started + 12 * 3_600_000;
    const statusOf = (j: Job) => {
      const i = Math.floor((now() - j.started) / stepMs);
      if (j.asks.length > 0) return i >= 1 ? "completed" : "queued";
      if (j.scenario === "failed" && i >= 3) return "failed";
      return i >= ORDER.length
        ? "completed"
        : i === 0
          ? "queued"
          : "processing";
    };
    const followUps = turns.filter((j) => j.kind === "follow_up").length;
    const rounds = turns.filter((j) => j.asks.length > 0).length;
    const redFlag = turns.some(
      (j) =>
        statusOf(j) === "completed" &&
        j.asks.length === 0 &&
        j.scenario === "review" &&
        has(j.question, "bleeding"),
    );
    const busy =
      statusOf(latest) === "queued" || statusOf(latest) === "processing";
    const left = Math.max(0, 5 - followUps);
    const openClar =
      latest.asks.length > 0 &&
      !latest.answeredBy &&
      statusOf(latest) === "completed";
    const state = busy
      ? "busy"
      : statusOf(root) !== "completed" && root.asks.length === 0
        ? "closed"
        : redFlag || now() >= closesAt || (left === 0 && !openClar)
          ? "closed"
          : "open";
    const closed_reason =
      state !== "closed"
        ? null
        : redFlag
          ? "red_flag"
          : now() >= closesAt
            ? "expired"
            : left === 0
              ? "follow_up_limit"
              : null;
    return {
      thread_id: thread,
      closes_at: new Date(closesAt).toISOString(),
      state,
      closed_reason,
      follow_ups_left: left,
      clarifications_left: Math.max(0, 2 - rounds),
      limits: {
        follow_ups: 5,
        clarify_rounds: 2,
        open_hours: 12,
        max_question: 1000,
        turns_per_hour: 30,
      },
      turns: turns.map((j) => {
        const status = statusOf(j);
        const done = status === "completed";
        const needs = done && j.asks.length > 0;
        const answer = done && !needs;
        if (needs) j.clarId ??= `mock-clar-${j.turnNo}-${thread.slice(-6)}`;
        return {
          query_id: [...jobs.entries()].find(([, x]) => x === j)![0],
          turn_no: j.turnNo,
          turn_kind: j.kind,
          status,
          outcome: needs ? "needs_info" : answer ? "answer" : null,
          question: j.question,
          added: j.kind === "clarification" ? renderAdded(j) : [],
          unavailable: j.kind === "clarification" ? (j.unavailable ?? []) : [],
          decision: answer
            ? FIXTURES[j.scenario as keyof typeof FIXTURES].decision
            : null,
          trust_band: null,
          response_available: answer,
          red_flag:
            answer && j.scenario === "review" && has(j.question, "bleeding"),
          clarification: needs
            ? {
                id: j.clarId,
                codes: j.asks.map((c) => CATALOGUE_ITEMS[c]),
                catalogue_version: CATALOGUE_VERSION,
                answered: Boolean(j.answeredBy),
                rating: j.rating ?? null,
              }
            : null,
          created_at: new Date(j.started).toISOString(),
        };
      }),
    };
  }
}

type Job = {
  started: number;
  scenario: Scenario;
  q: QueryCreateIn;
  /** The thread's root id (its own id for a first question). */
  thread: string;
  turnNo: number;
  kind: "question" | "follow_up" | "clarification";
  question: string;
  /** Details this turn asks for (non-empty: it ends needs_info). */
  asks: CatalogueCode[];
  clarId?: string;
  answeredBy?: string;
  rating?: "needed" | "not_needed";
  answers?: Record<string, ClarificationValue>;
  unavailable?: string[];
  parentAsks?: CatalogueCode[];
};

/** A clarification turn's values, in the catalogue's wording (as core's Render). */
function renderAdded(j: Job) {
  const out: { code: string; label: string; text: string }[] = [];
  for (const code of j.parentAsks ?? []) {
    const v = j.answers?.[code];
    if (v === undefined) continue;
    const item = CATALOGUE_ITEMS[code];
    let text = "";
    if (typeof v === "number") text = `${v} kg`;
    else if (Array.isArray(v)) {
      const input = CATALOGUE_ITEMS.danger_signs_child.input;
      text =
        v[0] === input.none.value
          ? input.none.label
          : v
              .map((x) => input.choices.find((c) => c.value === x)?.label ?? x)
              .join("; ");
    } else {
      const input = CATALOGUE_ITEMS.pregnancy_status.input;
      text = input.choices.find((c) => c.value === v.value)?.label ?? "";
      if (typeof v.gestation_weeks === "number")
        text += `, ${v.gestation_weeks} weeks`;
    }
    if (text) out.push({ code, label: item.label, text });
  }
  return out;
}

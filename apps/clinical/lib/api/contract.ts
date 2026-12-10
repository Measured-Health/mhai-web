// Mirrors mhai-multiagent docs/specs/2026-10-08-api-gateway-phase1-design.md §4.2.
// Temporary: Plan 2 replaces this file with types generated from openapi.json.

export type Sex = "female" | "male" | "other" | "unknown";
export type Urgency = "routine" | "urgent" | "emergency";
export type Stage =
  | "pii_masking"
  | "retrieval"
  | "generation"
  | "nli_verification"
  | "hga_verification"
  | "decision";

export interface QueryCreateIn {
  patient_data: {
    age: number;
    sex: Sex;
    symptoms: string[];
    medical_history?: string;
  };
  clinical_question: string;
  urgency: Urgency;
  specialty?: string;
  /** When the app queued the question offline (contract v1.2.0); checked, not stored. */
  client_created_at?: string;
  /**
   * The MHAI patient the question is about (core 1.22.0): a lower-case uuid.
   * Core answers 404 `not_found` unless it is an active patient of the
   * caller's hospital, and while EMR is off. Never queued offline.
   */
  patient_id?: string;
}

/**
 * Core 1.50.0 (additive): what the pipeline is doing now, names and counts
 * only, never text of the answer. `done` and `total` only while checking
 * claims. `rewriting_claim` is reserved (not sent yet). Read through
 * `readActivity` (lib/activity.ts), never directly.
 */
export type ActivityStep =
  | "preparing"
  | "finding_passages"
  | "writing"
  | "checking_claims"
  | "rewriting_claim"
  | "finishing";
export interface Activity {
  step: ActivityStep;
  done: number | null;
  total: number | null;
}

export interface QueryStatusOut {
  query_id: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number; // 0–1
  current_stage: Stage | null;
  error_code?: string;
  /** Core 1.50.0: while processing; absent from older cores. */
  activity?: Activity | null;
  /** Core 1.50.0: while queued, questions ahead, 0–3 (3 = 3 or more). */
  queue_ahead?: number | null;
  /**
   * Core 1.51.0 (interactive consultations): the consultation this question
   * is a turn of, its number (0 for the first question) and kind. Absent
   * from older cores. Read through `readTurnStatus` (lib/thread/read.ts).
   */
  thread_id?: string;
  turn_no?: number;
  turn_kind?: string;
  /**
   * Core 1.51.0: set when `completed`. `answer`: read the result.
   * `needs_info`: MHAI asked for details (the result is 404); read the
   * thread. Absent or null from older cores (an answer).
   */
  outcome?: string | null;
}

export interface Citation {
  chunk_id: string;
  source_title: string;
  excerpt: string;
  claim_text: string;
  nli_label: "ENTAILMENT" | "NEUTRAL" | "CONTRADICTION";
  nli_confidence: number;
  action: "PASS" | "FLAG" | "REDACT";
  reason: string;
  /**
   * Core 1.52.0 (additive, interactive consultations): true when this claim
   * contradicts an earlier checked answer of the same consultation. A
   * marker, never a gate. Read only through `differsFromEarlier`
   * (result-view.ts): absent or anything but `true` is false.
   */
  changed_from_earlier?: boolean;
}

/**
 * Core 1.30.0 (additive): a cited shared reference source (an FDA drug label
 * or a MedlinePlus health topic) as stored with the answer. `url` and
 * `attribution` are null when unknown. Read defensively (result-view.ts).
 */
export interface CitedSource {
  chunk_id: string;
  title: string;
  url: string | null;
  source: string;
  attribution: string | null;
}

/** Contract v1.2.0: provisional; typed, never shown (plan R12). */
export type TrustBand = "low" | "mid" | "high";

/**
 * Core 1.10.0 (additive): the cloud providers `generated_by.provider` can
 * name. That enum can't grow in /api/v1 (ADR 0012), so Google Gemini, added
 * in 1.16.0, is only in `provider_code`.
 */
export type CloudProvider = "anthropic" | "openai" | "xai";
/**
 * Where the answer was drafted (core 1.10.0, additive): `local`, or `cloud`
 * with the provider. Absent when unknown (an older pipeline, or a cloud
 * failure that produced no draft).
 */
export interface GeneratedBy {
  route: "local" | "cloud";
  /** null on a local answer, and on a cloud one from Gemini: read `provider_code`. */
  provider: CloudProvider | null;
  /**
   * Core 1.16.0: the provider as a code ("anthropic", "gemini", "openai",
   * "xai", or one added later, shown as it is); null on a local answer.
   */
  provider_code: string | null;
}

export interface ClinicalResultOut {
  query_id: string;
  decision: "PASS" | "REGENERATE" | "ESCALATE";
  verified: boolean;
  degraded: boolean;
  failed_agents: ("CCA" | "HGA")[];
  response_available: boolean;
  diagnosis: string | null;
  icd10_code: string | null;
  response_text: string;
  trust_score: number | null;
  /** Provisional banding of a verified answer's trust; null when unverified. Not shown (R12). */
  trust_band: TrustBand | null;
  citations: Citation[];
  /** The ids the answer cited. `citations` stays empty until the pipeline stores their details. */
  cited_chunk_ids: string[];
  /** Core 1.30.0: title, link and source credit of each cited reference source. */
  cited_sources?: CitedSource[];
  guardrail_details: {
    l1_persona: null;
    l2_entropy: { stability: number } | null;
    l3_nli: {
      pass_rate: number;
      claims_checked: number;
      model_loaded: boolean;
    };
    l4_trust: {
      trust_score: number;
      base_trust: number;
      flag_penalty: number;
    } | null;
    cascade_pass: boolean;
  };
  retrieval_ms: number;
  generation_ms: number;
  generated_by?: GeneratedBy;
  /**
   * Core 1.53.0: why the escalation guard escalated this answer, as codes
   * (`red_flag`, `outside_scope`, `missing_information`, ...); empty for
   * PASS and REGENERATE and for an escalation the guard didn't cause.
   * Absent from older cores. Read through `escalationOf` (result-view.ts).
   */
  escalation_reasons?: string[];
  /**
   * Core 1.55.0: the text was deleted 24 hours after the answer; the
   * answer, diagnosis and citations are empty, the decision stays. Absent
   * from older cores.
   */
  text_purged?: boolean;
}

export type FeedbackIn =
  | { query_id: string; action: "validate" }
  | {
      query_id: string;
      action: "correct";
      corrected_diagnosis: string;
      reason: string;
    };

export interface FeedbackOut {
  /** `queued` is frontend-only: saved for sync. */
  status: "recorded" | "pending_review" | "queued";
  correction_id?: string;
}

export interface Readiness {
  ok: boolean;
  degraded_services: string[];
}

// ── Corrections (Plan 3). Fields beyond the backend's `corrections` table
// are the assumed contract in spec §10 item 1. ──

/** `withdrawn` and `rejected` are assumed; the table has the other two. */
export type CorrectionStatus =
  "pending_review" | "approved" | "rejected" | "withdrawn";

export type RejectReasonCode =
  "not_supported" | "needs_rewording" | "unsafe" | "out_of_scope";

/** A person as the API shows them: never an id (CONTRIBUTING). */
export interface PersonOut {
  display_name: string;
  full_name: string | null;
  specialty: string | null;
  hospital: string | null;
}

/** What the system said, embedded because the reviewer can't load the result. */
export interface CorrectionOriginalOut {
  decision: ClinicalResultOut["decision"];
  degraded: boolean;
  diagnosis: string | null;
  icd10_code: string | null;
  response_text: string;
  citations: Pick<Citation, "source_title" | "claim_text" | "action">[];
}

/** The consultation as it was asked (patient details already masked). */
export interface CorrectionConsultationOut {
  age: number;
  sex: Sex;
  symptoms: string[];
  clinical_question: string;
  urgency: Urgency;
  specialty: string | null;
  /** Core 1.51.0: the corrected answer's turn (0 for a first question). */
  turn_no?: number;
  /** Core 1.51.0: `question`, `follow_up` or `clarification`. */
  turn_kind?: string;
  /**
   * Core 1.51.0: the turns before the corrected one in the same
   * consultation, oldest first, masked copies only. Read through
   * `readEarlierTurns` (lib/thread/read.ts).
   */
  earlier_turns?: unknown;
}

export interface CorrectionOut {
  id: string;
  query_id: string;
  status: CorrectionStatus;
  corrected_diagnosis: string;
  reason: string;
  submitted_by: PersonOut;
  /** ISO 8601. */
  submitted_at: string;
  original: CorrectionOriginalOut;
  consultation: CorrectionConsultationOut;
  decided_by: PersonOut | null;
  /** ISO 8601; also set when withdrawn. */
  decided_at: string | null;
  rejection: { reason_code: RejectReasonCode; note: string | null } | null;
  /**
   * Core 1.55.0: the consultation's and the correction's text were deleted
   * 24 hours after the review; the text fields are then empty.
   */
  text_purged?: boolean;
}

export interface RejectIn {
  reason_code: RejectReasonCode;
  /** At most 500 characters; omitted when empty. */
  note?: string;
}

export interface FeedbackStatsOut {
  agreed: number;
  corrections_waiting: number;
  corrections_approved: number;
  corrections_rejected: number;
  corrections_withdrawn: number;
}

/** Options for a write that may be retried or sent while leaving the page. */
export interface WriteOpts {
  idempotencyKey?: string;
  keepalive?: boolean;
}

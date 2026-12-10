import type { ClinicalResultOut } from "./api/contract";
import {
  RESULT_LABEL,
  sourceStatus,
  type ResultKind,
  type SourceStatus,
} from "./labels";
import { isLiveDemoBuild } from "@/lib/demo";

export type { ResultKind };

/**
 * Why an ESCALATE escalated, in plain terms (core 1.53.0
 * `escalation_reasons`): a red-flag sign, a question MHAI doesn't answer,
 * missing details, another check, or (no reason given, or an older core)
 * the evidence falling short. Null for anything but an ESCALATE.
 */
export type Escalation =
  "red_flag" | "outside_scope" | "missing_information" | "other" | "evidence";

/** Core 1.55.0: what a result whose text was deleted shows. */
export const TEXT_DELETED_TITLE = "Text deleted 24 hours after the answer";
export const TEXT_DELETED_NOTE =
  "The question and answer were deleted 24 hours after the answer, as your hospital's privacy rules require. The record that it was asked is kept. Start a new consultation to ask again.";

export interface ResultView {
  kind: ResultKind;
  /** Core 1.55.0: the text was deleted; nothing of the answer is shown. */
  textPurged: boolean;
  escalation: Escalation | null;
  /**
   * The model's draft on screen: `shown`; `collapsed` behind "Show the
   * unverified draft" (every ESCALATE, owner's decision of 1 Dec); `hidden`,
   * never shown, copied or printed, when the escalation is a red flag or a
   * question MHAI doesn't answer (only the banner and the reason).
   */
  draft: "shown" | "collapsed" | "hidden";
  title: string;
  icd10: string | null;
  body: string;
  confidence: { label: string; bars: 1 | 2 | 3 | 4 | 5 } | null;
  /** Screen banner; exports reuse the same title and body. */
  banner: { tone: "warn" | "bad"; title: string; body: string } | null;
  reducedAccuracy: boolean;
  claims: { verified: number; total: number };
  measures: { label: string; value: number }[]; // 0–1, only those the API returned
  stability: number | null; // 0–1 answer stability, null when the API didn't return it
  sources: {
    title: string;
    status: SourceStatus;
    uses: number;
    excerpt: string;
  }[];
  seconds: string;
  /**
   * The answer cites sources, but their details aren't stored yet
   * (contract v1.2.0): the evidence panel says they can't be shown, never
   * that none were used.
   */
  detailsNotStored: boolean;
  /**
   * Who drafted the answer, from `generated_by`, with the notice a cloud
   * draft carries; null when the API didn't say.
   */
  generatedBy: { label: string; notice: string | null } | null;
  /**
   * The cited reference sources (core 1.30.0): title, an https link or
   * null, who published it, and its credit notice. Empty when none.
   */
  references: {
    title: string;
    url: string | null;
    source: string;
    attribution: string | null;
  }[];
}

/** The only link shape shown: https, a host name, a plain path and query. */
const SOURCE_URL =
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?:\/[A-Za-z0-9._~%/?=&+-]*)?$/;
const MAX_REFERENCES = 50;

const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() !== "" && v.length <= max ? v : null;

/**
 * Read defensively: an entry needs a title and a source; a link only when
 * it is an https page of the shape above (else no link); each chunk once.
 */
export function referencesView(s: unknown): ResultView["references"] {
  if (!Array.isArray(s)) return [];
  const out: ResultView["references"] = [];
  const seen = new Set<string>();
  for (const e of s.slice(0, MAX_REFERENCES)) {
    if (typeof e !== "object" || e === null) continue;
    const { chunk_id, title, url, source, attribution } = e as Record<
      string,
      unknown
    >;
    const t = text(title, 300);
    const src = text(source, 64);
    if (typeof chunk_id !== "string" || seen.has(chunk_id) || !t || !src)
      continue;
    seen.add(chunk_id);
    out.push({
      title: t,
      url:
        typeof url === "string" && url.length <= 500 && SOURCE_URL.test(url)
          ? url
          : null,
      source: src,
      attribution: text(attribution, 600),
    });
  }
  return out;
}

const PROVIDER_NAME: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  xai: "xAI",
  gemini: "Google Gemini",
};
/** A provider code's shape: a short lower-case word (core 1.16.0). */
const PROVIDER_CODE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const LOCAL_DRAFT = "Drafted by MHAI's own model";
/** The public demo's local route: the backend's labelled sample answers. */
export const DEMO_DRAFT =
  "Drafted by the demo's sample answers (no trained model yet)";
export const MASKED_NOTICE =
  "Identifying patient details were masked where detected before the question was sent.";

/** A provider's name: the company's when known, else the code as it is. */
function providerName(v: unknown, asIs: boolean): string | null {
  if (typeof v !== "string") return null;
  if (Object.hasOwn(PROVIDER_NAME, v)) return PROVIDER_NAME[v]!;
  return asIs && PROVIDER_CODE.test(v) ? v : null;
}

/**
 * Read defensively: "local" only when the reply says local; any cloud
 * route says cloud, naming the provider from `provider_code` (core 1.16.0;
 * the only field that names Google Gemini, shown as it is when this app
 * doesn't know it), else from `provider` when it is one this app knows.
 * Anything else shows nothing (show only what the API returns).
 */
export function generatedByView(g: unknown): ResultView["generatedBy"] {
  if (typeof g !== "object" || g === null) return null;
  const { route, provider, provider_code } = g as {
    route?: unknown;
    provider?: unknown;
    provider_code?: unknown;
  };
  if (route === "local" && provider === null && provider_code == null)
    return {
      label: isLiveDemoBuild() ? DEMO_DRAFT : LOCAL_DRAFT,
      notice: null,
    };
  if (route !== "cloud") return null;
  const name =
    providerName(provider_code, true) ?? providerName(provider, false);
  return {
    label: name
      ? `Drafted by ${name} (cloud AI)`
      : "Drafted by a cloud AI model",
    notice: MASKED_NOTICE,
  };
}

/** The neutral notice on a follow-up's claim that changed (design §7.8). */
export const DIFFERS_FROM_EARLIER = "Differs from the earlier answer";

/**
 * Read defensively (core 1.52.0): a claim differs from the earlier answer
 * only when its citation says `changed_from_earlier: true`; absent, null or
 * any other value is false. A notice only: it changes no decision.
 */
export function differsFromEarlier(c: unknown): boolean {
  return (
    typeof c === "object" &&
    c !== null &&
    (c as { changed_from_earlier?: unknown }).changed_from_earlier === true
  );
}

// Worst status wins when one source backs several claims.
const STATUS_RANK: Record<SourceStatus, number> = {
  verified: 0,
  review: 1,
  removed: 2,
};

function barsFor(score: number | null, kind: ResultKind): 1 | 2 | 3 | 4 | 5 {
  if (kind === "high") return score !== null && score >= 0.85 ? 5 : 4;
  return score !== null && score >= 0.42 ? 3 : 2;
}

const REASON = /^[a-z][a-z0-9_]{0,40}$/;

/**
 * Reads `escalation_reasons` defensively: codes of the code shape only, at
 * most 20. A red flag wins over everything; then a question MHAI doesn't
 * answer; then missing details; any other code is "other". No code (or an
 * older core) is the evidence falling short, as before.
 */
export function escalationOf(
  r: Pick<ClinicalResultOut, "decision" | "escalation_reasons">,
): Escalation | null {
  if (r.decision !== "ESCALATE") return null;
  const codes = Array.isArray(r.escalation_reasons)
    ? r.escalation_reasons
        .slice(0, 20)
        .filter((c): c is string => typeof c === "string" && REASON.test(c))
    : [];
  if (codes.includes("red_flag")) return "red_flag";
  if (codes.includes("outside_scope")) return "outside_scope";
  if (codes.includes("missing_information")) return "missing_information";
  return codes.length > 0 ? "other" : "evidence";
}

export const REVIEW_TITLE =
  "This result needs clinician review before any clinical action is taken";
export const OUTSIDE_SCOPE_TITLE = "MHAI doesn't answer this kind of question";
/** What the banner says for each reason an answer escalated. */
export const ESCALATION_TEXT: Record<Escalation, string> = {
  red_flag:
    "The case has a red-flag (danger) sign, so MHAI gives no answer for it. Assess the patient now and follow your hospital's escalation process.",
  outside_scope:
    "MHAI answers clinical questions about the patient in front of you. It doesn't look up other patients' records or answer non-clinical requests.",
  missing_information:
    "Details MHAI needs to answer this safely were missing from the question.",
  other:
    "MHAI couldn't fully check this answer, so it needs clinician review before use.",
  evidence:
    "The evidence didn't support enough of this answer for the system to stand behind it.",
};
/** The heading shown instead of the model's diagnosis when the draft is hidden. */
export const HIDDEN_TITLE: Record<"red_flag" | "outside_scope", string> = {
  red_flag: "Red-flag sign: escalate",
  outside_scope: "Not a question MHAI answers",
};

/** Safety rule: degraded or escalated → needs review, never a confidence level. */
export function resultKind(
  r: Pick<ClinicalResultOut, "decision" | "degraded">,
): ResultKind {
  if (r.degraded || r.decision === "ESCALATE") return "review";
  return r.decision === "REGENERATE" ? "caution" : "high";
}

export function toResultView(r: ClinicalResultOut): ResultView {
  const kind = resultKind(r);

  // Deleted text: the decision is all that is left, and nothing else of
  // the answer is shown, copied or printed.
  if (r.text_purged === true)
    return {
      kind,
      textPurged: true,
      escalation: null,
      draft: "hidden",
      title: TEXT_DELETED_TITLE,
      icd10: null,
      body: "",
      confidence: null,
      banner: null,
      reducedAccuracy: false,
      claims: { verified: 0, total: 0 },
      measures: [],
      stability: null,
      sources: [],
      seconds: ((r.retrieval_ms + r.generation_ms) / 1000).toFixed(1),
      detailsNotStored: false,
      generatedBy: null,
      references: [],
    };

  const verified = r.citations.filter((c) => c.action === "PASS").length;
  const open = r.citations.length - verified;

  // Only ESCALATE says the evidence fell short. A degraded result needs review
  // because checks ran in a reduced mode; that says nothing about the evidence.
  const escalation = escalationOf(r);
  const hidden = escalation === "red_flag" || escalation === "outside_scope";
  const banner: ResultView["banner"] =
    kind === "review"
      ? {
          tone: "bad",
          title:
            escalation === "outside_scope" ? OUTSIDE_SCOPE_TITLE : REVIEW_TITLE,
          body: escalation
            ? ESCALATION_TEXT[escalation]
            : "Checks ran in a reduced mode, so this answer needs clinician review before use.",
        }
      : kind === "caution"
        ? {
            tone: "warn",
            title: "Use with caution",
            body:
              open > 0
                ? `${open} recommendation${open === 1 ? "" : "s"} couldn't be matched to a guideline. Check before acting.`
                : "Check this answer against your own judgement before acting.",
          }
        : null;

  const { l3_nli } = r.guardrail_details;
  const measures: ResultView["measures"] = [];
  if (l3_nli.model_loaded && l3_nli.claims_checked > 0) {
    measures.push({ label: "Evidence match", value: l3_nli.pass_rate });
  }
  if (r.guardrail_details.l2_entropy) {
    measures.push({
      label: "Answer stability",
      value: r.guardrail_details.l2_entropy.stability,
    });
  }

  const byTitle = new Map<string, ResultView["sources"][number]>();
  for (const c of r.citations) {
    const status = sourceStatus(c.action);
    const seen = byTitle.get(c.source_title);
    if (seen) {
      seen.uses += 1;
      if (STATUS_RANK[status] > STATUS_RANK[seen.status]) seen.status = status;
    } else
      byTitle.set(c.source_title, {
        title: c.source_title,
        status,
        uses: 1,
        excerpt: c.excerpt,
      });
  }

  // A hidden draft leaves nothing of the model's on the view: no diagnosis,
  // code, text, sources or who drafted it. Only the banner and the reason.
  if (hidden)
    return {
      kind,
      textPurged: false,
      escalation,
      draft: "hidden",
      title: HIDDEN_TITLE[escalation as keyof typeof HIDDEN_TITLE],
      icd10: null,
      body: "",
      confidence: null,
      banner,
      reducedAccuracy: false,
      claims: { verified: 0, total: 0 },
      measures: [],
      stability: null,
      sources: [],
      seconds: ((r.retrieval_ms + r.generation_ms) / 1000).toFixed(1),
      detailsNotStored: false,
      generatedBy: null,
      references: [],
    };

  return {
    kind,
    textPurged: false,
    escalation,
    draft: escalation ? "collapsed" : "shown",
    title: r.diagnosis ?? "Clinical assessment",
    icd10: r.icd10_code,
    body: r.response_text,
    confidence:
      kind === "review" || r.trust_score === null
        ? null
        : { label: RESULT_LABEL[kind], bars: barsFor(r.trust_score, kind) },
    banner,
    reducedAccuracy: !r.guardrail_details.l3_nli.model_loaded,
    claims: { verified, total: r.citations.length },
    measures,
    stability: r.guardrail_details.l2_entropy?.stability ?? null,
    sources: [...byTitle.values()],
    seconds: ((r.retrieval_ms + r.generation_ms) / 1000).toFixed(1),
    detailsNotStored:
      r.citations.length === 0 && (r.cited_chunk_ids?.length ?? 0) > 0,
    generatedBy: generatedByView(r.generated_by),
    references: referencesView(r.cited_sources),
  };
}

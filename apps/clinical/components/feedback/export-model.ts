import type { Citation } from "@/lib/api/contract";
import { DIFFERS_FROM_EARLIER, type ResultView } from "@/lib/result-view";
import { sourceStatus, type SourceStatus } from "@/lib/labels";
import type { parseBody } from "../result/parse-body";

export const REDACTED_STEP = "[removed by safety checks]";
export const DISCLAIMER =
  "Decision support only. Final clinical judgement rests with the treating clinician.";

/** Shown above the title of a Needs-review result (screen, text and print). */
export const REVIEW_EYEBROW = "Possible assessment · not verified";
/** The reduced-accuracy notice (screen, text and print). */
export const REDUCED_ACCURACY = {
  title: "Reduced-accuracy mode",
  body: "Evidence checking is running in reduced-accuracy mode.",
} as const;

export const SOURCE_STATUS_TEXT: Record<SourceStatus, string> = {
  verified: "verified",
  review: "needs review",
  removed: "removed",
};

export interface ExportModel {
  /** Same wording as the screen banner (review and caution results). */
  banner: { title: string; body: string } | null;
  /** Same notice as the screen when evidence checking ran in reduced accuracy. */
  notice: { title: string; body: string } | null;
  /** "Possible assessment · not verified" for review results. */
  eyebrow: string | null;
  title: string;
  icd10: string | null;
  /** Null for review results and when the API returned no score. */
  confidence: { label: string; bars: number } | null;
  summary: string;
  /** The sources the summary cites, by their number in `sources`. */
  summaryRefs: number[];
  /**
   * The steps, numbered through; `group` is the step's heading in the
   * step-by-step format ("Assess"), null otherwise. `refs` are the sources
   * it cites, by their number in `sources`. `note` is "Differs from the
   * earlier answer" on a follow-up's changed step, null otherwise.
   */
  steps: {
    n: number;
    text: string;
    redacted: boolean;
    refs: number[];
    group: string | null;
    note: string | null;
  }[];
  sources: { n: number; title: string; status: SourceStatus }[];
  safety: { verified: number; total: number; consistentReasoning: boolean };
  disclaimer: string;
}

/** Single source of truth for the text export and the print sheet. */
export function toExportModel(
  view: ResultView,
  parsed: ReturnType<typeof parseBody>,
): ExportModel {
  // A hidden draft (red flag, outside what MHAI answers) is never copied or
  // printed: only the banner, the reason and the plain heading.
  const body =
    view.draft === "hidden"
      ? { ...parsed, summary: "", summaryCitations: [], steps: [] }
      : parsed;
  const titles = view.sources.map((s) => s.title);
  // A source's number, once each; a check with no listed source has none.
  const refsOf = (cs: Citation[]) => [
    ...new Set(
      cs.map((c) => titles.indexOf(c.source_title) + 1).filter((n) => n > 0),
    ),
  ];
  return {
    banner: view.banner
      ? { title: view.banner.title, body: view.banner.body }
      : null,
    notice: view.reducedAccuracy ? { ...REDUCED_ACCURACY } : null,
    eyebrow:
      view.kind === "review" && view.draft !== "hidden" ? REVIEW_EYEBROW : null,
    title: view.title,
    icd10: view.icd10,
    confidence: view.kind === "review" ? null : view.confidence,
    summary: body.summary,
    summaryRefs: refsOf(body.summaryCitations),
    steps: body.steps.map((s, i) => {
      const redacted = s.citations.some(
        (c) => sourceStatus(c.action) === "removed",
      );
      return {
        n: i + 1,
        text: redacted ? REDACTED_STEP : s.text,
        redacted,
        refs: redacted ? [] : refsOf(s.citations),
        group: s.group,
        note: s.differs && !redacted ? DIFFERS_FROM_EARLIER : null,
      };
    }),
    sources: view.sources.map((s, i) => ({
      n: i + 1,
      title: s.title,
      status: s.status,
    })),
    safety: {
      verified: view.claims.verified,
      total: view.claims.total,
      consistentReasoning: view.stability !== null,
    },
    disclaimer: DISCLAIMER,
  };
}

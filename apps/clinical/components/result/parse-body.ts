import type { Citation } from "@/lib/api/contract";
import { differsFromEarlier } from "@/lib/result-view";

export interface ParsedStep {
  text: string;
  /**
   * The checks of the claims this step makes (from `citations`), at most one
   * per check, in the order the step cites them. Empty when none was found.
   */
  citations: Citation[];
  /** The step's heading in the step-by-step format ("Assess"); null otherwise. */
  group: string | null;
  /**
   * "Differs from the earlier answer" (core 1.52.0): set only on a
   * follow-up's step when one of its checks says `changed_from_earlier`.
   */
  differs?: true;
}

export interface ParsedBody {
  summary: string;
  /** The checks of the claims made in the summary. */
  summaryCitations: Citation[];
  steps: ParsedStep[];
}

/**
 * A knowledge-base tag as the answer models write it: `[KB#6500003]`, or
 * several in one bracket (`[KB#1234, KB#5678]`).
 */
const KB_ID = String.raw`KB#[A-Za-z0-9_.:-]{1,16}`;
const KB_TAG = new RegExp(
  String.raw`\[\s*(${KB_ID}(?:\s*[,;]\s*${KB_ID})*)\s*\]`,
  "g",
);
/** "ANSWER:" at the start of the step-by-step format. */
const ANSWER = /^\s*ANSWER\s*:\s*/i;
/** "STEP 1 - ASSESS:" (also "STEP 2 – DOSE:", "STEP 3: ADVISE:"). */
const STEP = /\bSTEP\s*(\d{1,2})\s*[-–:]\s*([A-Za-z][A-Za-z /]{0,20}?)\s*:\s*/g;
/** The step labels the format allows, in plain words. */
const GROUP: Record<string, string> = {
  ASSESS: "Assess",
  MANAGE: "Manage",
  AVOID: "Avoid",
  DOSE: "Dose",
  MONITOR: "Monitor",
  ADVISE: "Advise",
};

function groupName(label: string): string {
  const l = label.trim().replace(/\s+/g, " ");
  return (
    GROUP[l.toUpperCase()] ??
    l.charAt(0).toUpperCase() + l.slice(1).toLowerCase()
  );
}

/** The tags of a piece of text, in order, once each. */
function tagsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(KB_TAG))
    for (const id of m[1]!.split(/[,;]/).map((s) => s.trim()))
      if (!out.includes(id)) out.push(id);
  return out;
}

/** The text a clinician reads: no tags, no space left before punctuation. */
function untagged(text: string): string {
  return text
    .replace(KB_TAG, "")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Text as the answer checks compare it (the pipeline's claim text): no
 * "ANSWER:" or step label, no tags, one space, no trailing full stop.
 */
function comparable(text: string): string {
  return untagged(
    text.replace(ANSWER, "").replace(new RegExp(STEP.source, "i"), ""),
  )
    .replace(/[\s.]+$/, "")
    .toLowerCase();
}

/**
 * The checks of a piece of text: for each tag it carries, the checks of that
 * source whose claim is part of the text. A tag with no such check shows no
 * check at all, never a guessed one.
 */
function checksFor(text: string, checks: Citation[]): Citation[] {
  const tags = tagsOf(text);
  if (tags.length === 0) return [];
  const own = comparable(text);
  const out: Citation[] = [];
  for (const tag of tags)
    for (const c of checks) {
      if (c.chunk_id !== tag || out.includes(c)) continue;
      const claim = comparable(c.claim_text);
      if (claim !== "" && own.includes(claim)) out.push(c);
    }
  return out;
}

/** The step-by-step answer format ("ANSWER: STEP 1 - ASSESS: ..."), or null. */
function parseSteps(text: string, checks: Citation[]): ParsedBody | null {
  const marks = [...text.matchAll(STEP)];
  if (marks.length === 0) return null;
  const head = text.slice(0, marks[0]!.index).replace(ANSWER, "");
  const steps: ParsedStep[] = [];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1]!.index : text.length;
    const body = text.slice(m.index + m[0].length, end);
    const t = untagged(body);
    if (t === "") return;
    steps.push({
      text: t,
      citations: checksFor(body, checks),
      group: groupName(m[2]!),
    });
  });
  return {
    summary: untagged(head),
    summaryCitations: checksFor(head, checks),
    steps,
  };
}

/**
 * Two body formats:
 *
 * - **Step by step** (our own model's): "ANSWER:" then "STEP n - LABEL:"
 *   sentences, on separate lines or run together. Each becomes a numbered
 *   step under its label's heading (Assess, Manage, ...); anything before
 *   the first step is the summary.
 * - **Otherwise:** non-bullet lines form the summary; lines starting with
 *   "- " are next steps. A trailing "[n]" links a step to citations[n-1];
 *   markers outside the list are dropped rather than guessed.
 *
 * Knowledge-base tags (`[KB#…]`) never show as text: each one links its
 * sentence to the checks of the claims it makes, by source and claim, and
 * those show as the usual citation chips. The words are never changed.
 *
 * `followUp`: this is a later turn of a consultation (turn 1 or later). Only
 * there may a step carry `differs` ("Differs from the earlier answer",
 * core 1.52.0): a first question has no earlier answer to differ from.
 */
export function parseBody(
  text: string,
  citations: Citation[],
  followUp = false,
): ParsedBody {
  const body = parseSteps(text, citations) ?? parseLines(text, citations);
  if (!followUp) return body;
  return {
    ...body,
    steps: body.steps.map((s) =>
      s.citations.some(differsFromEarlier)
        ? { ...s, differs: true as const }
        : s,
    ),
  };
}

/** The bullet format: summary lines, then "- " steps. */
function parseLines(text: string, citations: Citation[]): ParsedBody {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const head = lines.filter((l) => !l.startsWith("- "));
  const summaryCitations: Citation[] = [];
  for (const l of head)
    for (const c of checksFor(l, citations))
      if (!summaryCitations.includes(c)) summaryCitations.push(c);
  return {
    summary: untagged(head.join(" ")),
    summaryCitations,
    steps: lines
      .filter((l) => l.startsWith("- "))
      .map((l): ParsedStep => {
        const m = l.slice(2).match(/^(.*?)\s*\[(\d+)\]\s*$/);
        const raw = m ? m[1]! : l.slice(2);
        const n = m ? Number(m[2]) : 0;
        const c = n >= 1 ? citations[n - 1] : undefined;
        return {
          text: untagged(raw),
          citations: c ? [c] : checksFor(raw, citations),
          group: null,
        };
      }),
  };
}

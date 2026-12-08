import type { ResultView } from "@/lib/result-view";
import type { parseBody } from "../result/parse-body";
import { SOURCE_STATUS_TEXT, toExportModel } from "./export-model";

export function resultAsText(
  view: ResultView,
  parsed: ReturnType<typeof parseBody>,
): string {
  const m = toExportModel(view, parsed);
  const out: string[] = [];
  if (m.banner) out.push(m.banner.title, m.banner.body, "");
  if (m.notice) out.push(`${m.notice.title}: ${m.notice.body}`, "");
  if (m.eyebrow) out.push(m.eyebrow);
  out.push(m.icd10 ? `${m.title} (ICD-10 ${m.icd10})` : m.title);
  // A caution banner already says "Use with caution": don't repeat it.
  if (m.confidence && m.confidence.label !== m.banner?.title)
    out.push(m.confidence.label);
  if (m.summary) out.push("", `${m.summary}${refText(m.summaryRefs)}`);
  if (m.steps.length) {
    out.push("", "Recommended next steps:");
    let group: string | null = null;
    for (const s of m.steps) {
      // The step-by-step format: a heading each time the kind changes.
      if (s.group && s.group !== group) out.push(`${s.group}:`);
      group = s.group;
      out.push(
        `${s.n}. ${s.text}${refText(s.refs)}${s.note ? ` (${s.note})` : ""}`,
      );
    }
  }
  if (m.sources.length)
    out.push(
      "",
      "Sources:",
      ...m.sources.map(
        (s) =>
          `[${s.n}] ${s.title}${s.status === "verified" ? "" : ` (${SOURCE_STATUS_TEXT[s.status]})`}`,
      ),
    );
  out.push(
    "",
    `Safety checks: patient data protected${m.safety.consistentReasoning ? ", consistent reasoning" : ""}, ${m.safety.verified} of ${m.safety.total} claims verified`,
    "",
    m.disclaimer,
  );
  return out.join("\n");
}

/** " [1] [2]": the sources a sentence cites, by their number. */
const refText = (refs: number[]) => refs.map((r) => ` [${r}]`).join("");

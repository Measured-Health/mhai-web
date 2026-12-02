import type { Citation } from "@/lib/api/contract";
import { differsFromEarlier } from "@/lib/result-view";

export interface ParsedBody {
  summary: string;
  steps: { text: string; citation?: Citation; differs?: true }[];
}

/**
 * Body format: non-bullet lines form the summary; lines starting with "- "
 * are next steps. A trailing "[n]" links a step to citations[n-1]; markers
 * outside the list are dropped rather than guessed.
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
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const summary = lines.filter((l) => !l.startsWith("- ")).join(" ");
  const steps = lines
    .filter((l) => l.startsWith("- "))
    .map((l) => {
      const m = l.slice(2).match(/^(.*?)\s*\[(\d+)\]\s*$/);
      const t = m ? m[1] : l.slice(2);
      const n = m ? Number(m[2]) : 0;
      const c = n >= 1 ? citations[n - 1] : undefined;
      if (!c) return { text: t };
      return followUp && differsFromEarlier(c)
        ? { text: t, citation: c, differs: true as const }
        : { text: t, citation: c };
    });
  return { summary, steps };
}

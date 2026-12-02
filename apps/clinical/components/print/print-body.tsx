"use client";
import Link from "next/link";
import { notFound } from "next/navigation";
import { use, useEffect, useState } from "react";
import { useQueries } from "@tanstack/react-query";
import { PrintSheet, PrintThreadSheet } from "@/components/print/print-sheet";
import { parseBody } from "@/components/result/parse-body";
import { toThreadExport } from "@/components/feedback/thread-export";
import { getClient } from "@/lib/api/client";
import type { ClinicalResultOut } from "@/lib/api/contract";
import { useQueryStatus, useResult, useThread } from "@/lib/queries";
import { completeness, knownLastTurn } from "@/lib/thread/complete";
import { LATER_MISSING } from "@/lib/thread/wording";
import { toResultView } from "@/lib/result-view";
import { useSession } from "@/lib/session-store";

export function PrintBody({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const item = useSession().get(id);
  // The whole consultation when it is a thread (core 1.51.0); a 404 (off)
  // or an older core prints the single answer, as before, unless this
  // session knows of later turns.
  const th = useThread(id, Boolean(item));
  const st = useQueryStatus(id);
  const statusSettled = st.status !== undefined || Boolean(st.error);
  const thread = th.thread;
  const known = knownLastTurn(id, item?.lastTurnNo, st);
  const whole = completeness(th, known);
  const rootAnswered = thread ? thread.turns[0]?.outcome === "answer" : true;
  const r = useResult(id, Boolean(item) && whole === "whole" && rootAnswered);
  const later = (thread?.turns ?? []).filter(
    (t) => t.turnNo > 0 && t.outcome === "answer",
  );
  const turnResults = useQueries({
    queries: later.map((t) => ({
      queryKey: ["result", t.queryId],
      queryFn: () => getClient().getResult(t.queryId),
      enabled: whole === "whole",
      staleTime: Infinity,
      gcTime: 30 * 60_000,
    })),
  });
  const [printedAt] = useState(() => new Date().toLocaleString());
  const results = new Map<string, ClinicalResultOut>();
  if (r.data) results.set(id, r.data);
  later.forEach((t, i) => {
    const d = turnResults[i]?.data;
    if (d) results.set(t.queryId, d);
  });
  const turnsSettled = turnResults.every((q) => !q.isPending);
  // A later answer that couldn't be loaded: never a printout without it.
  const laterFailed = turnResults.some((q) => q.isError);
  const multi = thread !== null && thread.turns.length > 1;
  const rootError = rootAnswered && r.isError;
  const missing = whole === "missing" || laterFailed;
  const ready = Boolean(
    item &&
    statusSettled &&
    whole === "whole" &&
    !missing &&
    !rootError &&
    (rootAnswered ? r.data : true) &&
    (multi || !rootAnswered ? thread && turnsSettled : true),
  );
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => window.print(), 300);
    return () => clearTimeout(t);
  }, [ready]);
  // Unknown id, or a consultation from a session that has ended.
  if (!item) notFound();
  if (!ready) {
    const refused = missing || whole === "unknown" || rootError;
    return (
      <div className="p-10 text-center text-ink-3">
        <p role={refused ? "alert" : "status"}>
          {missing
            ? `${LATER_MISSING}, so it isn't printed. Go back and reload the page to try again.`
            : whole === "unknown"
              ? "This consultation couldn't be loaded in full, so it isn't printed. Go back and reload the page to try again."
              : rootError
                ? "This result couldn't be loaded for printing."
                : "Preparing the printout…"}
        </p>
        {refused && (
          <Link
            href={`/c/${id}`}
            className="mt-3 inline-flex min-h-11 items-center text-sm text-mint-deep"
          >
            ← Back to result
          </Link>
        )}
      </div>
    );
  }
  const back = (
    <Link
      href={`/c/${id}`}
      className="block p-4 text-sm text-mint-deep print:hidden"
    >
      ← Back to result
    </Link>
  );
  if (thread && (multi || !rootAnswered))
    return (
      <>
        {back}
        <PrintThreadSheet
          turns={toThreadExport(thread, results)}
          query={item.query}
          // A whole consultation: each turn's agreement is its own, so
          // the footer names none.
          printedAt={printedAt}
        />
      </>
    );
  const data = r.data!;
  return (
    <>
      {back}
      <PrintSheet
        view={toResultView(data)}
        parsed={parseBody(data.response_text, data.citations)}
        query={item.query}
        agreedAt={item.agreedAt}
        feedback={item.feedback}
        printedAt={printedAt}
      />
    </>
  );
}

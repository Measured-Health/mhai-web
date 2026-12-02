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
import { useResult, useThread } from "@/lib/queries";
import { toResultView } from "@/lib/result-view";
import { useSession } from "@/lib/session-store";

export function PrintBody({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const item = useSession().get(id);
  // The whole consultation when it is a thread (core 1.51.0); a 404 (off)
  // or an older core prints the single answer, as before.
  const th = useThread(id, Boolean(item));
  const thread = th.thread;
  const threadSettled = Boolean(thread) || th.unavailable || th.failed;
  const rootAnswered = thread ? thread.turns[0]?.outcome === "answer" : true;
  const r = useResult(id, Boolean(item) && threadSettled && rootAnswered);
  const later = (thread?.turns ?? []).filter(
    (t) => t.turnNo > 0 && t.outcome === "answer",
  );
  const turnResults = useQueries({
    queries: later.map((t) => ({
      queryKey: ["result", t.queryId],
      queryFn: () => getClient().getResult(t.queryId),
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
  const multi = thread !== null && thread.turns.length > 1;
  const rootError = rootAnswered && r.isError;
  const ready = Boolean(
    item &&
    threadSettled &&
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
  if (!ready)
    return (
      <div className="p-10 text-center text-ink-3">
        <p role="status">
          {rootError || (!rootAnswered && th.failed)
            ? "This result couldn't be loaded for printing."
            : "Preparing the printout…"}
        </p>
        {rootError && (
          <Link
            href={`/c/${id}`}
            className="mt-3 inline-flex min-h-11 items-center text-sm text-mint-deep"
          >
            ← Back to result
          </Link>
        )}
      </div>
    );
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

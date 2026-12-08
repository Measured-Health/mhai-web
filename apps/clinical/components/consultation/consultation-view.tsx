"use client";
import { notFound, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelRight } from "lucide-react";
import type { Activity, Stage } from "@/lib/api/contract";
import { HighlightProvider } from "@/lib/highlight";
import { useNow } from "@mhai/ui/hooks/use-now";
import { useShortcuts } from "@/lib/hooks/use-shortcuts";
import { useOutbox } from "@/lib/offline/outbox-context";
import {
  useQueryStatus,
  useResult,
  useSubmitQuery,
  useThread,
} from "@/lib/queries";
import { toResultView } from "@/lib/result-view";
import { editHref } from "@/lib/edit-link";
import { completeness, knownLastTurn } from "@/lib/thread/complete";
import { LATER_MISSING } from "@/lib/thread/wording";
import { useSession } from "@/lib/session-store";
import { EvidenceDock } from "../evidence/evidence-dock";
import { YourQuestionPanel } from "../form/side-panels";
import { ExportMenu, type ExportMenuHandle } from "../feedback/export-menu";
import { FeedbackBar, type FeedbackBarHandle } from "../feedback/feedback-bar";
import {
  Composer,
  TurnBlock,
  TurnBody,
  type TurnHandles,
} from "../thread/thread-view";
import { ProcessingView } from "../processing/processing-view";
import { parseBody } from "../result/parse-body";
import { ResultCard } from "../result/result-card";
import { ResultSkeleton } from "../result/result-skeleton";
import { useShell } from "../shell/app-shell";
import { MenuButton } from "../shell/menu-button";
import { TopBar } from "../shell/top-bar";
import { FailedView } from "../states/failed-view";
import { WaitingToSend } from "./waiting-to-send";

/** Ticks its own clock so only this part re-renders while analysing. */
function Analysing({
  stage,
  progress,
  startedAt,
  activity,
  queueAhead,
}: {
  stage: Stage | null;
  progress: number;
  startedAt: number;
  activity: Activity | null;
  queueAhead: number | null;
}) {
  const now = useNow(200);
  return (
    <ProcessingView
      stage={stage}
      progress={progress}
      elapsedMs={now - startedAt}
      activity={activity}
      queueAhead={queueAhead}
    />
  );
}

/** One consultation: analysing → result, or Couldn't complete (failed or stalled). */
export function ConsultationView({ id }: { id: string }) {
  // Every hook runs before the not-found exit below (rules of hooks).
  const router = useRouter();
  const { navigate } = useShell();
  const { get, update, noteTurn } = useSession();
  const item = get(id);
  // A question saved offline that has since reached the server.
  const outbox = useOutbox();
  const real = outbox.resolved[id];
  // A follow-up that waited on this device reached the server.
  const sentHere = outbox.sentTurns[id] ?? 0;
  const st = useQueryStatus(id);
  // Core 1.51.0: a first question can end asking for details (no result).
  const answered = st.status === "completed" && st.outcome === "answer";
  const needsInfo = st.status === "completed" && st.outcome === "needs_info";
  const result = useResult(id, answered);
  // The consultation as a thread, once the first question is finished; 404
  // (switched off) leaves today's single answer.
  const th = useThread(
    id,
    st.status === "completed" && st.outcome !== "unknown",
  );
  const thread = th.thread;
  // Later turns never go missing silently: every turn this session knows
  // of (a sent turn's number, an earlier read, this id's own turn_no) must
  // be in the thread, and readable.
  const whole = completeness(th, knownLastTurn(id, item?.lastTurnNo, st));
  const lastRead = thread?.turns[thread.turns.length - 1]?.turnNo;
  useEffect(() => {
    if (lastRead !== undefined) noteTurn(id, lastRead);
  }, [id, lastRead, noteTurn]);
  const resubmit = useSubmitQuery();
  const [panel, setPanel] = useState(true);
  const fbRef = useRef<FeedbackBarHandle>(null);
  const exRef = useRef<ExportMenuHandle>(null);
  const handles: TurnHandles = useRef(new Map());
  const [picked, setPicked] = useState<string | null>(null);

  const data = result.data;
  const view = useMemo(() => (data ? toResultView(data) : null), [data]);
  const parsed = useMemo(
    () => (data ? parseBody(data.response_text, data.citations) : null),
    [data],
  );
  // The turn whose evidence the dock shows: the one picked, else the latest
  // answered turn, else the first question.
  const answeredTurns = thread?.turns.filter((t) => t.outcome === "answer");
  const selectedId =
    (picked && answeredTurns?.some((t) => t.queryId === picked)
      ? picked
      : answeredTurns?.[answeredTurns.length - 1]?.queryId) ?? id;
  const later = selectedId !== id;
  const selResult = useResult(selectedId, later);
  const selData = later ? selResult.data : data;
  const selView = useMemo(
    () => (selData ? toResultView(selData) : null),
    [selData],
  );
  const rootDone = view !== null && parsed !== null;
  const done = rootDone || (needsInfo && thread !== null);
  // A status call that gave up (405, 413, or 503 after its retries) is the
  // failed view too; no code is ever shown. So is an outcome this app
  // doesn't know, and a request for details whose thread can't be read.
  const failed =
    st.status === "failed" ||
    st.stalled ||
    Boolean(st.error) ||
    result.isError ||
    st.outcome === "unknown" ||
    (needsInfo && (th.failed || th.unavailable));
  // A hidden draft (red flag, outside what MHAI answers) never names the
  // model's diagnosis, not even in the history list.
  const diagnosis =
    view?.draft === "hidden" ? undefined : (data?.diagnosis ?? undefined);
  const refetchThread = th.refetch;
  const onSettled = useCallback(() => void refetchThread(), [refetchThread]);
  useEffect(() => {
    if (sentHere > 0) void refetchThread();
  }, [sentHere, refetchThread]);
  const dockView = selView ?? view;
  const handle = (k: "fb" | "ex") =>
    later
      ? handles.current.get(selectedId)?.[k]
      : k === "fb"
        ? fbRef.current
        : exRef.current;

  useShortcuts(
    done
      ? {
          e: () => setPanel((p) => !p),
          // A one-key sign-off on a Needs-review result is too easy to
          // trigger (and it prints): "Mark as reviewed" needs the button.
          a: () => {
            if (selView && selView.kind !== "review")
              (handle("fb") as FeedbackBarHandle | null | undefined)?.agree();
          },
          c: () =>
            (handle("fb") as FeedbackBarHandle | null | undefined)?.correct(),
          // The selected turn only (design §4.6).
          "shift+c": () =>
            (handle("ex") as ExportMenuHandle | null | undefined)?.copy(),
          // Through the shell's guard: a correction being typed prompts first.
          "mod+p": () => navigate(`/print/${id}`),
        }
      : {},
  );

  useEffect(() => {
    if (view)
      update(id, {
        kind: view.kind,
        // What the screen showed, so history never labels a level it hid.
        confidenceLabel: view.confidence?.label ?? null,
        flagged: view.kind !== "high",
        // Without a diagnosis keep the symptom title rather than a generic one.
        ...(diagnosis ? { title: view.title, diagnosis } : {}),
      });
    else if (failed) update(id, { kind: "failed" });
  }, [id, view, failed, diagnosis, update]);

  useEffect(() => {
    if (real) router.replace(`/c/${real}`);
  }, [real, router]);

  if (real) return null; // on the way to /c/<real id>
  // Unknown id, or a consultation from a session that has ended.
  if (!item) notFound();

  if (item.pending)
    return (
      <>
        <TopBar
          title={item.title}
          urgency={item.urgency}
          leading={<MenuButton />}
        />
        <div className="flex-1 overflow-auto px-4 pb-10 pt-7 md:px-[26px]">
          <WaitingToSend item={item} />
        </div>
      </>
    );

  const analysing = !failed && !done && st.status !== "completed";
  return (
    <HighlightProvider>
      <TopBar
        title={item.title}
        urgency={item.urgency}
        sub={
          rootDone
            ? `Completed in ${view.seconds} s`
            : `Started ${new Date(item.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        }
        leading={<MenuButton />}
        actions={
          done &&
          dockView && (
            <button
              type="button"
              aria-pressed={panel}
              onClick={() => setPanel((p) => !p)}
              className="hidden h-[34px] items-center gap-1.5 rounded-[10px] border border-line bg-white px-3 text-[12.5px] text-ink-2 lg:flex"
            >
              <PanelRight aria-hidden className="size-4" />
              Evidence panel
            </button>
          )
        }
      />
      <div
        className={
          (done && dockView && panel) || analysing
            ? "grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_300px] xl:grid-cols-[minmax(0,1fr)_330px]"
            : "flex min-h-0 flex-1"
        }
      >
        {/* Bottom room below lg for the fixed evidence summary bar (bottom-[88px] / md:bottom-5). */}
        <div className="min-w-0 flex-1 overflow-auto px-4 pb-44 pt-7 md:px-[26px] md:pb-28 lg:pb-10">
          {failed ? (
            <FailedView
              stalled={st.stalled}
              retrying={resubmit.isPending}
              retryError={resubmit.isError}
              onRetry={() =>
                resubmit.mutate(item.query, {
                  onSuccess: ({ query_id }) => router.replace(`/c/${query_id}`),
                })
              }
              onEdit={() => router.push(editHref(id))}
            />
          ) : done ? (
            <>
              {rootDone ? (
                <div
                  className={
                    thread &&
                    later === false &&
                    (answeredTurns?.length ?? 0) > 1
                      ? "rounded-[22px] ring-2 ring-mint/50"
                      : undefined
                  }
                >
                  <ResultCard
                    view={view}
                    parsed={parsed}
                    onEdit={() => router.push(editHref(id))}
                    actions={
                      <FeedbackBar
                        ref={fbRef}
                        queryId={id}
                        view={view}
                        trailing={
                          <ExportMenu
                            ref={exRef}
                            queryId={id}
                            view={view}
                            parsed={parsed}
                          />
                        }
                      />
                    }
                  />
                  {thread && (answeredTurns?.length ?? 0) > 1 && (
                    <div className="mx-auto mt-2 hidden max-w-[700px] justify-end lg:flex">
                      <button
                        type="button"
                        aria-pressed={!later}
                        onClick={() => setPicked(id)}
                        className="min-h-9 rounded-full border border-line bg-white px-3.5 text-[13px] font-semibold text-ink-2"
                      >
                        {later ? "Show its evidence" : "Evidence shown"}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                thread && (
                  <TurnBody
                    thread={thread}
                    turn={thread.turns[0]!}
                    rootId={id}
                    handles={handles}
                    onSettled={onSettled}
                  />
                )
              )}
              {thread?.turns.slice(1).map((t) => (
                <TurnBlock
                  key={t.queryId}
                  thread={thread}
                  turn={t}
                  selected={t.queryId === selectedId && t.outcome === "answer"}
                  onSelect={
                    t.outcome === "answer"
                      ? () => setPicked(t.queryId)
                      : undefined
                  }
                >
                  <TurnBody
                    thread={thread}
                    turn={t}
                    rootId={id}
                    handles={handles}
                    onSettled={onSettled}
                  />
                </TurnBlock>
              ))}
              {(whole === "missing" || (whole === "unknown" && rootDone)) && (
                <div
                  role="alert"
                  className="card-v3 mx-auto mt-8 max-w-[700px] p-5 text-[14px] text-ink-2"
                >
                  <p className="font-semibold">
                    {whole === "missing"
                      ? `${LATER_MISSING}.`
                      : "This consultation couldn't be loaded in full. Any later questions aren't shown."}
                  </p>
                  <p className="mt-1 text-[13px] text-ink-3">
                    It can&apos;t be printed until they load.
                  </p>
                  <button
                    type="button"
                    onClick={() => void refetchThread()}
                    className="mt-3 min-h-11 rounded-full border border-line bg-white px-4 text-[13px] font-semibold text-ink-2"
                  >
                    Try again
                  </button>
                </div>
              )}
              {thread && whole !== "missing" && (
                <Composer thread={thread} rootId={id} onSent={onSettled} />
              )}
            </>
          ) : st.status === "completed" ? (
            // Result is still being fetched (failure is handled above).
            <ResultSkeleton />
          ) : (
            <Analysing
              stage={st.stage}
              progress={st.progress}
              startedAt={item.createdAt}
              activity={st.activity}
              queueAhead={st.queueAhead}
            />
          )}
        </div>
        {done && dockView && <EvidenceDock view={dockView} open={panel} />}
        {analysing && <YourQuestionPanel query={item.query} />}
      </div>
    </HighlightProvider>
  );
}

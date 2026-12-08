"use client";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MessageSquarePlus, Send } from "lucide-react";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { useNow } from "@mhai/ui/hooks/use-now";
import { useOutbox } from "@/lib/offline/outbox-context";
import { TURN_FAILURE_TEXT, turnFailure } from "@/lib/offline/outbox";
import {
  turnErrorText,
  useCreateTurn,
  useQueryStatus,
  useRateClarification,
  useResult,
} from "@/lib/queries";
import { toResultView, type ResultView } from "@/lib/result-view";
import { editHref } from "@/lib/edit-link";
import { charCount, buildFollowUp } from "@/lib/thread/clarify-form";
import type { Thread, Turn } from "@/lib/thread/read";
import {
  askedAfter,
  BUSY_NOTE,
  CLARIFICATION_PENDING,
  closedText,
  RED_FLAG_CLOSED,
  threadMeta,
  turnWords,
} from "@/lib/thread/wording";
import type { TurnCreateIn } from "@/lib/api/thread-contract";
import { ExportMenu, type ExportMenuHandle } from "../feedback/export-menu";
import { FeedbackBar, type FeedbackBarHandle } from "../feedback/feedback-bar";
import { ProcessingView } from "../processing/processing-view";
import { parseBody } from "../result/parse-body";
import { ResultCard } from "../result/result-card";
import { ResultSkeleton } from "../result/result-skeleton";
import { CANT_SHOW, ClarifyCard } from "./clarify-card";

/** Handles of each answered turn's feedback bar and copy, by query id. */
export type TurnHandles = RefObject<
  Map<string, { fb: FeedbackBarHandle | null; ex: ExportMenuHandle | null }>
>;

function setHandle(
  handles: TurnHandles,
  id: string,
  k: "fb" | "ex",
  h: FeedbackBarHandle | ExportMenuHandle | null,
) {
  const m = handles.current;
  const cur = m.get(id) ?? { fb: null, ex: null };
  m.set(id, { ...cur, [k]: h });
}

/** The answer card of one turn, with its own feedback and copy. */
export function AnsweredTurn({
  queryId,
  rootId,
  view,
  parsed,
  handles,
}: {
  queryId: string;
  rootId: string;
  view: ResultView;
  parsed: ReturnType<typeof parseBody>;
  handles: TurnHandles;
}) {
  const router = useRouter();
  return (
    <ResultCard
      view={view}
      parsed={parsed}
      // The consultation's own entries: the first question's form.
      onEdit={() => router.push(editHref(rootId))}
      actions={
        <FeedbackBar
          ref={(h) => setHandle(handles, queryId, "fb", h)}
          queryId={queryId}
          rootId={rootId}
          view={view}
          trailing={
            <ExportMenu
              ref={(h) => setHandle(handles, queryId, "ex", h)}
              // Print and PDF cover the whole consultation.
              queryId={rootId}
              view={view}
              parsed={parsed}
            />
          }
        />
      }
    />
  );
}

/** A later turn's result, fetched for that turn alone. */
function TurnResult({
  turn,
  rootId,
  handles,
}: {
  turn: Turn;
  rootId: string;
  handles: TurnHandles;
}) {
  const r = useResult(turn.queryId, true);
  const view = useMemo(() => (r.data ? toResultView(r.data) : null), [r.data]);
  const parsed = useMemo(
    () =>
      r.data
        ? parseBody(r.data.response_text, r.data.citations, turn.turnNo > 0)
        : null,
    [r.data, turn.turnNo],
  );
  if (r.isError)
    return (
      <p className="card-v3 mx-auto max-w-[700px] p-5 text-[14px] text-ink-3">
        This answer couldn&apos;t be loaded. Reload the page to try again.
      </p>
    );
  if (!view || !parsed) return <ResultSkeleton />;
  return (
    <AnsweredTurn
      queryId={turn.queryId}
      rootId={rootId}
      view={view}
      parsed={parsed}
      handles={handles}
    />
  );
}

/** A turn in flight: today's progress view, for that turn. */
function TurnProgress({ turn, onSettled }: { turn: Turn; onSettled(): void }) {
  const st = useQueryStatus(turn.queryId);
  const now = useNow(200);
  const settled = st.status === "completed" || st.failed;
  useEffect(() => {
    if (settled) onSettled();
  }, [settled, onSettled]);
  return (
    <ProcessingView
      stage={st.stage}
      progress={st.progress}
      elapsedMs={now - turn.createdAt}
      activity={st.activity}
      queueAhead={st.queueAhead}
    />
  );
}

/** What one turn shows below the clinician's words. */
export function TurnBody({
  thread,
  turn,
  rootId,
  root,
  handles,
  onSettled,
}: {
  thread: Thread;
  turn: Turn;
  rootId: string;
  /** Turn 0's own card, when it is an answer (rendered as today). */
  root?: ReactNode;
  handles: TurnHandles;
  onSettled(): void;
}) {
  const latest = thread.turns[thread.turns.length - 1];
  const create = useCreateTurn(rootId);
  const rate = useRateClarification(rootId);
  const outbox = useOutbox();
  // A turn of this consultation waits on this device: the form is locked
  // until it is sent (or deleted), so no second turn can wait behind it.
  const waitingHere = outbox.items.some(
    (i) =>
      i.kind === "turn" &&
      i.status === "waiting" &&
      i.payload.rootId === rootId,
  );
  if (turn.status === "queued" || turn.status === "processing")
    return <TurnProgress turn={turn} onSettled={onSettled} />;
  if (turn.status === "failed")
    return (
      <p className="card-v3 mx-auto max-w-[700px] p-5 text-[14px] text-ink-2">
        {turn.kind === "follow_up"
          ? "This follow-up couldn't be completed. You can ask it again."
          : "This couldn't be completed."}
      </p>
    );
  if (turn.outcome === "answer")
    return root ?? <TurnResult turn={turn} rootId={rootId} handles={handles} />;
  if (turn.outcome === "needs_info") {
    const canAnswer =
      thread.state === "open" &&
      latest?.queryId === turn.queryId &&
      turn.clarification?.answered === false;
    return (
      <ClarifyCard
        // A new request after a reload starts with an empty form.
        key={turn.clarification?.id ?? turn.queryId}
        clarification={turn.clarification}
        canAnswer={canAnswer}
        sending={create.isPending}
        sendError={
          create.isError
            ? turnErrorText(create.error, thread.turnsPerHour)
            : null
        }
        sent={create.isSuccess ? (create.data?.status ?? null) : null}
        waitingHere={waitingHere}
        onSubmit={(t: TurnCreateIn) => create.send(t, true)}
        onRate={(r) =>
          turn.clarification && rate.rate(turn.clarification.id, r)
        }
        rating={{ pending: rate.isPending, failed: rate.isError }}
      />
    );
  }
  return (
    <p className="card-v3 mx-auto max-w-[700px] p-5 text-[14px] text-ink-3">
      {CANT_SHOW}
    </p>
  );
}

/**
 * One later turn: the clinician's own words (or "Details added: ..."),
 * "Asked after: answer N", then the turn's own card. Selecting it shows its
 * evidence in the dock.
 */
export function TurnBlock({
  thread,
  turn,
  selected,
  onSelect,
  children,
}: {
  thread: Thread;
  turn: Turn;
  selected: boolean;
  onSelect?(): void;
  children: ReactNode;
}) {
  const after = askedAfter(thread.turns, turn);
  const words = turnWords(thread.turns, turn);
  return (
    <section
      aria-label={turn.kind === "follow_up" ? "Follow-up" : "Details added"}
      data-turn={turn.turnNo}
      className="mt-8"
    >
      <div className="mx-auto mb-3 max-w-[700px]">
        {after && (
          <p className="text-[11px] font-semibold uppercase tracking-[.1em] text-ink-3">
            {after}
          </p>
        )}
        <p className="mt-1 ml-auto w-fit max-w-[85%] whitespace-pre-line rounded-2xl rounded-br-md bg-lilac px-4 py-2.5 text-[14px] text-ink [overflow-wrap:anywhere]">
          {words}
        </p>
      </div>
      <div
        className={selected ? "rounded-[22px] ring-2 ring-mint/50" : undefined}
      >
        {children}
      </div>
      {onSelect && (
        <div className="mx-auto mt-2 hidden max-w-[700px] justify-end lg:flex">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={selected}
            onClick={onSelect}
          >
            {selected ? "Evidence shown" : "Show its evidence"}
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * Under the latest turn: one box for a follow-up (at most 1,000
 * characters), what is left, and why nothing more can be asked when the
 * consultation is closed (design §4.1, §4.2, §4.5, §4.7).
 */
export function Composer({
  thread,
  rootId,
  onSent,
}: {
  thread: Thread;
  rootId: string;
  onSent(): void;
}) {
  const router = useRouter();
  const id = useId();
  const outbox = useOutbox();
  const create = useCreateTurn(rootId);
  const [text, setText] = useState("");
  const max = thread.maxQuestion;
  const waiting = outbox.items.filter(
    (i) => i.kind === "turn" && i.payload.rootId === rootId,
  );
  const newConsultation = (
    <Button variant="soft" onClick={() => router.push(editHref(rootId))}>
      <MessageSquarePlus aria-hidden className="size-4" />
      Start a new consultation
    </Button>
  );
  const pendingNotes = waiting.map((i) => (
    <div key={i.id} className="mb-3">
      <Banner
        tone={i.status === "failed" ? "bad" : "info"}
        title={
          i.status === "failed"
            ? TURN_FAILURE_TEXT[turnFailure(i.error)]
            : "Saved on this device"
        }
      >
        {i.status === "failed"
          ? "It is kept on this device until you delete it, or for 72 hours."
          : "It will be sent automatically when the connection allows."}
        <span className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void outbox.discard(i.id)}
          >
            Delete it
          </Button>
          {i.status === "failed" &&
            turnFailure(i.error) === "thread_closed" &&
            newConsultation}
        </span>
      </Banner>
    </div>
  ));

  if (thread.state === "closed")
    return (
      <div className="mx-auto mt-8 max-w-[700px]">
        {pendingNotes}
        {thread.closedReason === "red_flag" ? (
          <Banner tone="bad" title="No further follow-ups">
            {RED_FLAG_CLOSED}
          </Banner>
        ) : (
          <div className="card-v3 p-5">
            <p className="text-[14px] text-ink-2">
              {closedText(thread.closedReason, thread.closesAt)}
            </p>
            <div className="mt-3">{newConsultation}</div>
          </div>
        )}
      </div>
    );

  const busy = thread.state === "busy";
  const oneWaiting = waiting.some((i) => i.status === "waiting");
  const noFollowUps = thread.followUpsLeft < 1;
  // Core 1.51.0 refuses a follow-up (409 `clarification_pending`) while the
  // latest request for details is unanswered: answer it first.
  const last = thread.turns[thread.turns.length - 1];
  const detailsOpen =
    last?.outcome === "needs_info" && last.clarification?.answered !== true;
  const disabled =
    busy || oneWaiting || noFollowUps || detailsOpen || create.isPending;
  const n = charCount(text);
  const turn = buildFollowUp(text, max);
  return (
    <div className="mx-auto mt-8 max-w-[700px]">
      {pendingNotes}
      <form
        className="card-v3 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (disabled || !turn) return;
          create.send(turn, !busy, {
            onSuccess: () => {
              setText("");
              onSent();
            },
          });
        }}
      >
        <label htmlFor={`${id}-q`} className="text-[13px] font-semibold">
          Ask a follow-up
        </label>
        <textarea
          id={`${id}-q`}
          rows={3}
          value={text}
          disabled={disabled}
          maxLength={max * 2}
          aria-describedby={`${id}-meta`}
          onChange={(e) => setText(e.target.value)}
          placeholder={
            noFollowUps ? undefined : "For example: what if she is pregnant?"
          }
          className="mt-1.5 w-full resize-y rounded-[12px] border border-line bg-white px-3 py-2.5 text-[14px] focus-visible:outline-2 focus-visible:outline-mint-deep disabled:bg-bg"
        />
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p id={`${id}-meta`} className="text-[12.5px] text-ink-3">
            {busy ? (
              <span role="status">{BUSY_NOTE}</span>
            ) : detailsOpen ? (
              CLARIFICATION_PENDING
            ) : noFollowUps ? (
              "No follow-ups left in this consultation."
            ) : (
              threadMeta(thread)
            )}
            {!busy && !detailsOpen && !noFollowUps && n > 0 && (
              <span className={n > max ? " text-bad" : undefined}>
                {" "}
                · {n.toLocaleString()} / {max.toLocaleString()}
              </span>
            )}
          </p>
          <Button
            type="submit"
            size="sm"
            className="ml-auto"
            disabled={disabled || !turn}
          >
            <Send aria-hidden className="size-4" />
            Send
          </Button>
        </div>
        {create.isError && (
          <div className="mt-3">
            <Banner tone="bad" title="Follow-up not sent">
              {turnErrorText(create.error, thread.turnsPerHour)}
            </Banner>
          </div>
        )}
        {noFollowUps && !busy && <div className="mt-3">{newConsultation}</div>}
      </form>
    </div>
  );
}

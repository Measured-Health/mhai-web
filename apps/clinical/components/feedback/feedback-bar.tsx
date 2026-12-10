"use client";
import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { Check, PenLine } from "lucide-react";
import { useFeedback } from "@/lib/queries";
import type { ResultView } from "@/lib/result-view";
import { useSession } from "@/lib/session-store";
import { UnsavedGuard } from "../states/unsaved-guard";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { CorrectionForm } from "./correction-form";

export type FeedbackBarHandle = {
  agree(): void;
  correct(): void;
  isCorrecting(): boolean;
};

export function FeedbackBar({
  queryId,
  rootId,
  view,
  onDone,
  trailing,
  ref,
}: {
  queryId: string;
  /**
   * The consultation's first question, when `queryId` is a later turn of it
   * (feedback per turn, design §9.1): the sent marker is kept on the root's
   * history item, by turn.
   */
  rootId?: string;
  view: ResultView;
  onDone?(k: "agree" | "correct"): void;
  trailing?: React.ReactNode;
  ref?: Ref<FeedbackBarHandle>;
}) {
  const fb = useFeedback();
  const session = useSession();
  const turn = rootId !== undefined && rootId !== queryId ? rootId : null;
  const sent = turn
    ? session.get(turn)?.turnFeedback?.[queryId]
    : session.get(queryId)?.feedback;
  const { get, update: rawUpdate } = session;
  const update = useCallback(
    (
      id: string,
      p: { feedback: "agree" | "correct" | "reviewed"; agreedAt?: number },
    ) => {
      if (!turn) return rawUpdate(id, p);
      rawUpdate(turn, {
        turnFeedback: { ...(get(turn)?.turnFeedback ?? {}), [id]: p.feedback },
      });
    },
    [turn, get, rawUpdate],
  );
  const [local, setMode] = useState<
    "idle" | "correcting" | "agreed" | "corrected"
  >("idle");
  // A stored marker wins, so a remount (print round trip) can't resend.
  const mode =
    sent === "correct"
      ? "corrected"
      : sent === "agree" || sent === "reviewed"
        ? "agreed"
        : local;
  // Saved on this device, offline or on a weak connection (sent later).
  const [queued, setQueued] = useState(false);
  // A non-empty correction draft guards every route change (links, ⌘K, N,
  // ⌘P, tab close) with the same prompt as an unsent consultation draft.
  const [draftDirty, setDraftDirty] = useState(false);
  const { mutate } = fb;
  // A ref, so two keydowns in the same tick can't both pass the pending check.
  const inflight = useRef(false);
  const agree = useCallback(() => {
    if (inflight.current) return;
    inflight.current = true;
    mutate(
      { query_id: queryId, action: "validate" },
      {
        onSuccess: (out) => {
          setQueued(out.status === "queued");
          update(queryId, {
            agreedAt: Date.now(),
            feedback: view.kind === "review" ? "reviewed" : "agree",
          });
          setMode("agreed");
          onDone?.("agree");
        },
        onSettled: () => {
          inflight.current = false;
        },
      },
    );
  }, [mutate, update, queryId, view.kind, onDone]);
  const busy = fb.isPending;
  useImperativeHandle(
    ref,
    () => ({
      agree: () => {
        if (mode === "idle" && !busy && !view.textPurged) agree();
      },
      correct: () => {
        if (mode === "idle" && !view.textPurged) setMode("correcting");
      },
      isCorrecting: () => mode === "correcting",
    }),
    [mode, busy, agree, view.textPurged],
  );
  const done = mode === "agreed" || mode === "corrected";
  const agreeLabel = view.kind === "review" ? "Mark as reviewed" : "I agree";
  // Deleted text (core 1.55.0): nothing on screen to agree with or correct.
  if (view.textPurged) return null;
  return (
    <>
      {done && (
        <div className="order-first mb-3 w-full">
          <Banner
            tone="ok"
            title={
              queued
                ? "Saved on this device"
                : mode === "agreed"
                  ? "Thanks, your agreement was recorded"
                  : "Thanks, your correction was sent for review"
            }
          >
            {queued
              ? "It will be sent automatically when the connection allows."
              : mode === "agreed"
                ? "It helps us measure how often the system gets it right."
                : "A second clinician will review it before anything changes."}
          </Banner>
        </div>
      )}
      {fb.isError && !done && (
        <div className="order-first mb-3 w-full">
          <Banner tone="bad" title="Couldn't send your feedback">
            Check your connection and try again.
          </Banner>
        </div>
      )}
      <Button variant="agree" disabled={done || fb.isPending} onClick={agree}>
        <Check aria-hidden className="size-4" />
        {mode === "agreed" ? "Agreed" : agreeLabel}
      </Button>
      <Button
        variant="soft"
        disabled={done}
        aria-expanded={mode === "correcting"}
        onClick={() => setMode("correcting")}
        className={
          view.kind === "caution" && mode === "idle"
            ? "ring-2 ring-warn"
            : undefined
        }
      >
        <PenLine aria-hidden className="size-4" />
        Suggest correction
      </Button>
      {trailing}
      <UnsavedGuard
        dirty={mode === "correcting" && draftDirty}
        onDiscard={() => setMode("idle")}
      />
      {mode === "correcting" && (
        <div className="w-full">
          <CorrectionForm
            busy={fb.isPending}
            onCancel={() => setMode("idle")}
            onDirtyChange={setDraftDirty}
            onSubmit={(v) =>
              fb.mutate(
                { query_id: queryId, action: "correct", ...v },
                {
                  onSuccess: (out) => {
                    setQueued(out.status === "queued");
                    update(queryId, { feedback: "correct" });
                    setMode("corrected");
                    onDone?.("correct");
                  },
                },
              )
            }
          />
        </div>
      )}
    </>
  );
}

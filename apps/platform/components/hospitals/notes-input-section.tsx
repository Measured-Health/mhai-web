"use client";
import { useId, useState } from "react";
import { ApiError } from "@mhai/api-client/errors";
import type { Hospital } from "@/lib/api/contract";
import type {
  HospitalNotesInput,
  NotesInputIn,
} from "@/lib/api/notes-input-contract";
import { isPlatformAdmin, useAuth } from "@/lib/auth/auth-context";
import { isNotSwitchedOn, platformError } from "@/lib/errors";
import { useNotesInput, useSetNotesInput } from "@/lib/queries/notes-input";
import { useStepUpCall } from "@/lib/queries/step-up-call";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { useToast } from "@mhai/ui/toast";
import { CouldntLoad } from "../states/couldnt-load";
import { Loading } from "../states/loading";
import { NotAvailable } from "../states/not-available";
import { OfflineNote, useNeedsConnection } from "../states/offline-strip";
import { Section } from "./section";
import { codeOf, StepUpDialog, type StepUpInput } from "./step-up-dialog";

// A hospital's "Paste your clinical notes" (core 1.54.0; core design
// 2026-12-08, §3.3): clinicians paste their notes and MHAI fills the
// question form, which they check before sending. Off by default. Platform
// admins turn it on with their two-step code, and off at once with none.
// Auditors see it.

export const NOTES_SECTION_TITLE = "Paste your clinical notes";
export const NOTES_ABOUT =
  "Clinicians paste their notes and MHAI fills the question form from them. They check every field before sending. The notes aren't kept.";
export const NOTES_SIGN_OFF =
  "Turn on only once the clinical sign-off for this feature is recorded.";

/** The status, in plain words. */
export function notesStatus(d: HospitalNotesInput): string {
  if (!d.enabled) return "Off";
  return d.available
    ? "On"
    : "On for this hospital, but off for this deployment";
}

/** The section on a hospital's page. */
export function NotesInputSection({ hospital }: { hospital: Hospital }) {
  const id = useId();
  const { user } = useAuth();
  const toast = useToast();
  const net = useNeedsConnection(`${id}-offline`);
  const q = useNotesInput(hospital.id);
  const save = useStepUpCall(useSetNotesInput(hospital.id));
  const [asking, setAsking] = useState(false);
  const [gone, setGone] = useState(false);
  const canEdit = isPlatformAdmin(user) && hospital.status !== "removed";
  const d = q.data;

  const close = () => {
    setAsking(false);
    save.clear();
  };
  const send = (b: NotesInputIn) =>
    save.run(b, {
      onSuccess: (r) => {
        close();
        toast.show({
          title: r.enabled
            ? "Pasting clinical notes turned on"
            : "Pasting clinical notes turned off",
          tone: "ok",
          live: "polite",
        });
      },
      onError: (err) => {
        if (!(err instanceof ApiError)) return false;
        if (err.code === "not_found") {
          close();
          setGone(true);
          return true;
        }
        // Turning on always needs the code: ask for it.
        if (err.code === "mfa_required" && b.enabled && !asking) {
          save.clear();
          setAsking(true);
          return true;
        }
        return false;
      },
    });
  const confirm = (input: StepUpInput) =>
    send({ enabled: true, ...codeOf(input) } as NotesInputIn);

  let body;
  if (gone)
    body = (
      <Banner
        tone="warn"
        title={platformError(new ApiError(404, "not_found")).title}
      />
    );
  else if (d)
    body = (
      <div className="flex flex-col gap-3 text-[13.5px]">
        <p className="text-ink-2">{NOTES_ABOUT}</p>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[160px_1fr]">
          <dt className="text-ink-3">Status</dt>
          <dd className="font-semibold">{notesStatus(d)}</dd>
        </dl>
        {!d.enabled && canEdit && (
          <p className="text-[13px] text-ink-3">{NOTES_SIGN_OFF}</p>
        )}
        {!asking && save.error !== null && (
          <Banner tone="bad" title={platformError(save.error).title} />
        )}
        <OfflineNote id={`${id}-offline`} />
      </div>
    );
  // A core before 1.54.0 has no such route: a calm note, not a failure.
  else if (q.isError && isNotSwitchedOn(q.error))
    body = <NotAvailable what="pasting clinical notes" />;
  else if (q.isError)
    body = (
      <CouldntLoad
        what="pasting clinical notes"
        onRetry={() => void q.refetch()}
      />
    );
  else body = <Loading label="Loading pasting clinical notes" />;

  return (
    <Section
      title={NOTES_SECTION_TITLE}
      action={
        canEdit && d && !gone ? (
          d.enabled ? (
            <Button
              size="sm"
              variant="ghost"
              {...net.props}
              disabled={net.offline || save.busy}
              onClick={() => send({ enabled: false })}
            >
              {save.busy && !asking ? "Turning off…" : "Turn off"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              {...net.props}
              disabled={net.offline || save.busy}
              onClick={() => {
                save.clear();
                setAsking(true);
              }}
            >
              Turn on
            </Button>
          )
        ) : undefined
      }
    >
      {body}
      <StepUpDialog
        open={asking}
        title="Turn on pasting clinical notes?"
        intro={
          <p>{`Clinicians at ${hospital.name} will be able to paste their notes to fill the question form. Turning it on needs your two-step code. ${NOTES_SIGN_OFF}`}</p>
        }
        confirmLabel="Turn on"
        tone="primary"
        busy={save.busy}
        error={save.error}
        onClose={close}
        onConfirm={confirm}
      />
    </Section>
  );
}

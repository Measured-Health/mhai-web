"use client";
import { useState } from "react";
import type { HospitalSettingsOut } from "@/lib/api/admin-contract";
import { useSwitchOffNotesInput } from "@/lib/admin-queries";
import { adminError, type AdminError } from "@/lib/admin/errors";
import { Button } from "@mhai/ui/button";
import { Chip } from "@mhai/ui/chip";
import { useToast } from "@mhai/ui/toast";
import { ConfirmDialog } from "./confirm-dialog";

// "Paste your clinical notes" in the hospital admin's Settings (core 1.54.0;
// core design 2026-12-08, §3.3): off by default; only Measured Health turns
// it on; any hospital admin turns it off at once, with no code.

export const NOTES_SETTINGS_TITLE = "Paste your clinical notes";
export const NOTES_OFF_CONFIRM_TITLE = "Turn off pasting clinical notes?";
export const NOTES_OFF_BODY =
  "Clinicians won't see the box for pasting their notes. Forms already filled in stay as they are. Only Measured Health can turn this back on.";
export const NOTES_UNAVAILABLE_WHY =
  "This part of Settings couldn't be read. You can still turn it off.";

/** Whether Settings has the section at all: core 1.54.0 sent the part. */
export const hasNotesInput = (data: HospitalSettingsOut) =>
  data.notes_input !== undefined;

/** The section's body (the caller titles it `NOTES_SETTINGS_TITLE`). */
export function NotesInputSection({
  data,
  online,
}: {
  data: HospitalSettingsOut;
  online: boolean;
}) {
  const off = useSwitchOffNotesInput();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<AdminError | null>(null);
  if (!hasNotesInput(data)) return null;
  const n = data.notes_input;

  const turnOff = () => {
    setError(null);
    off.mutate(undefined, {
      onSuccess: () => {
        setConfirming(false);
        off.reset();
        toast.show({
          title: "Pasting clinical notes turned off",
          body: "Only Measured Health can turn it back on.",
          tone: "ok",
        });
      },
      onError: (e) => setError(adminError(e)),
    });
  };

  const status = !n
    ? {
        label: "Unavailable",
        tone: "muted" as const,
        why: NOTES_UNAVAILABLE_WHY,
      }
    : n.enabled
      ? {
          label: "On",
          tone: "ok" as const,
          why: "Clinicians can paste their notes and MHAI fills the question form. They check every field before sending. The notes aren't kept.",
        }
      : {
          label: "Off",
          tone: "muted" as const,
          why: "Clinicians fill the question form by hand. Only Measured Health can turn this on.",
        };

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3.5">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="text-[14px] font-semibold">
            Fill the question form from clinical notes
          </div>
          <p className="text-[12.5px] text-ink-3">{status.why}</p>
        </div>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      {n?.enabled !== false && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3.5">
          <Button
            variant="ghost"
            disabled={!online}
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            Turn off
          </Button>
          <span className="text-[12.5px] text-ink-3">
            At once, with no code. Only Measured Health can turn it back on.
          </span>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={NOTES_OFF_CONFIRM_TITLE}
        keepLabel="Keep on"
        confirmLabel="Turn off"
        onKeep={() => {
          setConfirming(false);
          setError(null);
          off.reset();
        }}
        onConfirm={turnOff}
        busy={off.isPending}
        error={error}
        offline={!online}
      >
        <p>{NOTES_OFF_BODY}</p>
      </ConfirmDialog>
    </>
  );
}

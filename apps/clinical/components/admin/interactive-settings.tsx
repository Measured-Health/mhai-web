"use client";
import { useId, useState, type ReactNode } from "react";
import {
  INTERACTIVE_LIMITS,
  interactiveField,
  type HospitalSettingsOut,
  type InteractiveField,
  type InteractiveLimit,
  type InteractiveSettings,
} from "@/lib/api/admin-contract";
import { useSwitchOffInteractive } from "@/lib/admin-queries";
import { adminError, type AdminError } from "@/lib/admin/errors";
import { Button } from "@mhai/ui/button";
import { Chip } from "@mhai/ui/chip";
import { useToast } from "@mhai/ui/toast";
import { ConfirmDialog } from "./confirm-dialog";

// Follow-up and clarifying questions in the hospital admin's Settings (core
// 1.51.0; owner's decisions of 2 Dec 2026): on by default; the five limits
// chosen from core's lists, under Measured Health's ceilings; raising one
// needs the admin's code (as a longer idle timeout); switching off is one
// step with no code, and only Measured Health switches it back on.

export const IC_TITLE = "Follow-up questions";
export const ABOVE_CEILING = "above Measured Health's limit";
export const OFF_CONFIRM_TITLE = "Switch off follow-up questions?";
export const OFF_BODY =
  "Clinicians won't be able to ask follow-up questions, and MHAI won't ask them for missing details. A question already being answered finishes. Only Measured Health can switch this back on.";
export const CLOUD_NOTE =
  "Your hospital's answers come from a cloud AI service. Follow-up questions and requests for details only work with Measured Health's own model for now, so clinicians don't see them.";

type Status = { label: string; tone: "ok" | "muted" | "warn"; why: string };

/** On, Off or Limited, and why, in plain words (never the position's code). */
export function interactiveStatus(ic: InteractiveSettings): Status {
  if (ic.position === "off")
    return {
      label: "Off",
      tone: "muted",
      why: "Switched off for your hospital. Only Measured Health can switch it back on.",
    };
  if (!ic.available)
    return {
      label: "Off",
      tone: "muted",
      why: "Measured Health has switched this off for now.",
    };
  if (ic.effective_position === "shadow")
    return ic.cloud_route && ic.position !== "shadow"
      ? { label: "Limited", tone: "warn", why: CLOUD_NOTE }
      : {
          label: "Limited",
          tone: "warn",
          why: "On trial: MHAI notes where it would have asked for details, but clinicians don't see anything new yet.",
        };
  if (ic.effective_position === "clarify")
    return {
      label: "Limited",
      tone: "warn",
      why: "MHAI can ask clinicians for missing details. Follow-up questions are off.",
    };
  return {
    label: "On",
    tone: "ok",
    why: "Clinicians can ask follow-up questions, and MHAI can ask them for missing details.",
  };
}

/** Each limit's label, hint and how a value reads. */
export const LIMIT_WORDS: Record<
  InteractiveLimit,
  { title: string; sub: string; value(n: number): string }
> = {
  follow_ups: {
    title: "Follow-up questions per consultation",
    sub: "Each one is checked like a new question.",
    value: (n) => (n === 0 ? "None" : String(n)),
  },
  clarify_rounds: {
    title: "Times MHAI can ask for missing details",
    sub: "Per consultation. After that, it goes to clinician review.",
    value: (n) => (n === 0 ? "Never" : String(n)),
  },
  clarify_items: {
    title: "Details asked for at a time",
    sub: "A short list gets answered.",
    value: (n) => String(n),
  },
  open_hours: {
    title: "A consultation stays open for",
    sub: "From the first question. After that, clinicians start a new one.",
    value: (n) => (n === 1 ? "1 hour" : `${n} hours`),
  },
  turns_per_hour: {
    title: "Questions per clinician per hour",
    sub: "Follow-ups and details together.",
    value: (n) => String(n),
  },
};

export type LimitOption = { value: number; label: string; disabled: boolean };

/**
 * A limit's choices, as core serves them. Those above Measured Health's
 * ceiling can't be chosen and say why.
 */
export function limitOptions(
  k: InteractiveLimit,
  choices: readonly number[],
  ceiling: number | null,
): LimitOption[] {
  return choices.map((n) => {
    const above = ceiling !== null && n > ceiling;
    const v = LIMIT_WORDS[k].value(n);
    return {
      value: n,
      label: above ? `${v} (${ABOVE_CEILING})` : v,
      disabled: above,
    };
  });
}

export const IC_UNAVAILABLE = `${IC_TITLE}: status unavailable`;
export const IC_UNAVAILABLE_WHY =
  "This part of Settings couldn't be read. You can still switch follow-up questions off.";

/** Whether Settings has the section at all: core 1.51.0 sent the part. */
export const hasInteractive = (data: HospitalSettingsOut) =>
  data.interactive !== undefined;

/** The section's parts, or null when they can't be shown (older core or unreadable). */
export function interactiveOf(data: HospitalSettingsOut) {
  const ic = data.interactive;
  if (!ic) return null;
  const choices = {} as Record<InteractiveLimit, number[]>;
  for (const k of INTERACTIVE_LIMITS) {
    const c = data.limits[interactiveField(k)];
    if (!c) return null;
    choices[k] = c;
  }
  return { ic, choices };
}

const select =
  "min-h-11 rounded-xl border border-lilac-2 bg-white px-3 text-[14px] focus-visible:outline-2 focus-visible:outline-mint-deep";

function Row({
  title,
  sub,
  subId,
  children,
}: {
  title: ReactNode;
  sub: ReactNode;
  subId?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3.5 first:border-t-0">
      <div className="min-w-0 flex-1 basis-[240px]">
        <div className="text-[14px] font-semibold">{title}</div>
        <p id={subId} className="text-[12.5px] text-ink-3">
          {sub}
        </p>
      </div>
      {children}
    </div>
  );
}

function LimitRow({
  k,
  choices,
  ceiling,
  saved,
  inForce,
  value,
  onChange,
}: {
  k: InteractiveLimit;
  choices: number[];
  ceiling: number | null;
  saved: number;
  inForce: number;
  value: number;
  onChange(v: number): void;
}) {
  const id = useId();
  const w = LIMIT_WORDS[k];
  const notes = [w.sub];
  if (ceiling !== null)
    notes.push(`Measured Health's limit: ${w.value(ceiling)}.`);
  // A ceiling lowered after the choice: the lower one is what applies.
  if (inForce !== saved && value === saved)
    notes.push(`In use now: ${w.value(inForce)}.`);
  return (
    <Row
      title={<label htmlFor={id}>{w.title}</label>}
      sub={notes.join(" ")}
      subId={`${id}-sub`}
    >
      <select
        id={id}
        className={select}
        aria-describedby={`${id}-sub`}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {limitOptions(k, choices, ceiling).map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

/**
 * The section's body (the caller titles it `IC_TITLE`): status, the five limits (saved with the rest of the form)
 * and "Switch off". `value` and `set` are the form's, by PATCH field.
 */
export function InteractiveSection({
  data,
  value,
  set,
  online,
}: {
  data: HospitalSettingsOut;
  value(f: InteractiveField): number;
  set(f: InteractiveField, v: number): void;
  online: boolean;
}) {
  const parts = interactiveOf(data);
  const off = useSwitchOffInteractive();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<AdminError | null>(null);
  if (!hasInteractive(data)) return null;

  const switchOff = () => {
    setError(null);
    off.mutate(undefined, {
      onSuccess: () => {
        setConfirming(false);
        off.reset();
        toast.show({
          title: "Follow-up questions switched off",
          body: "Only Measured Health can switch them back on.",
          tone: "ok",
        });
      },
      onError: (e) => setError(adminError(e)),
    });
  };

  // Switch off needs nothing from the part: it stays when the part can't
  // be read, so an admin can always turn the feature off.
  const status = parts ? interactiveStatus(parts.ic) : null;
  return (
    <>
      {parts && status ? (
        <>
          <Row title="Follow-up and clarifying questions" sub={status.why}>
            <Chip tone={status.tone}>{status.label}</Chip>
          </Row>
          {INTERACTIVE_LIMITS.map((k) => (
            <LimitRow
              key={k}
              k={k}
              choices={parts.choices[k]}
              ceiling={parts.ic.ceilings[k]}
              saved={parts.ic.limits[k]}
              inForce={parts.ic.effective[k]}
              value={value(interactiveField(k))}
              onChange={(v) => set(interactiveField(k), v)}
            />
          ))}
          <p className="pt-1 text-[12px] text-ink-3">
            A higher limit needs your two-step code. A lower one applies from
            the next question.
          </p>
        </>
      ) : (
        <Row title={IC_UNAVAILABLE} sub={IC_UNAVAILABLE_WHY}>
          <Chip tone="muted">Unavailable</Chip>
        </Row>
      )}
      {parts?.ic.position !== "off" && (
        <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-line pt-3.5">
          <Button
            variant="ghost"
            disabled={!online}
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            Switch off
          </Button>
          <span className="text-[12.5px] text-ink-3">
            At once, with no code. Only Measured Health can switch it back on.
          </span>
        </div>
      )}
      <ConfirmDialog
        open={confirming}
        title={OFF_CONFIRM_TITLE}
        keepLabel="Keep on"
        confirmLabel="Switch off"
        onKeep={() => {
          setConfirming(false);
          setError(null);
          off.reset();
        }}
        onConfirm={switchOff}
        busy={off.isPending}
        error={error}
        offline={!online}
      >
        <p>{OFF_BODY}</p>
      </ConfirmDialog>
    </>
  );
}

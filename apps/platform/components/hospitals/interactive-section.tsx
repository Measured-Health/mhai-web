"use client";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "@mhai/api-client/errors";
import type { Hospital } from "@/lib/api/contract";
import {
  DEFAULT_LIMITS,
  LIMITS,
  raises,
  type HospitalInteractive,
  type InteractiveCeilings,
  type InteractiveIn,
  type InteractiveLimit,
  type InteractiveLimits,
  type InteractivePosition,
} from "@/lib/api/interactive-contract";
import { isPlatformAdmin, useAuth } from "@/lib/auth/auth-context";
import { isNotSwitchedOn, platformError } from "@/lib/errors";
import { useInteractive, useSetInteractive } from "@/lib/queries/interactive";
import { useStepUpCall } from "@/lib/queries/step-up-call";
import { inputClass } from "@mhai/ui/auth/password-fields";
import { Banner } from "@mhai/ui/banner";
import { Button } from "@mhai/ui/button";
import { useToast } from "@mhai/ui/toast";
import { CouldntLoad } from "../states/couldnt-load";
import { Loading } from "../states/loading";
import { NotAvailable } from "../states/not-available";
import { OfflineNote, useNeedsConnection } from "../states/offline-strip";
import { Section } from "./section";
import { codeOf, StepUpDialog, type StepUpInput } from "./step-up-dialog";

// A hospital's follow-up and clarifying questions (core 1.51.0; owner's
// decisions of 2 Dec 2026): on by default. Platform admins set the
// position, the hospital's five limits and the ceilings its admin can't
// exceed; anything raised needs their two-step code, a change that only
// lowers needs none. Auditors see it.

export const IC_SECTION_TITLE = "Follow-up questions";
export const POSITION_LABEL: Record<InteractivePosition, string> = {
  off: "Off",
  shadow: "Trial only (clinicians see nothing new)",
  clarify: "MHAI asks for missing details; no follow-ups",
  clarify_and_follow_ups: "Follow-ups, and MHAI asks for missing details",
};
export const LIMIT_LABEL: Record<InteractiveLimit, string> = {
  follow_ups: "Follow-up questions per consultation",
  clarify_rounds: "Times MHAI can ask for missing details",
  clarify_items: "Details asked for at a time",
  open_hours: "Hours a consultation stays open",
  turns_per_hour: "Questions per clinician per hour",
};
export const CLOUD_CAPPED =
  "This hospital's answers come from a cloud provider, so it can only be Off or Trial: follow-ups and requests for details work only with Measured Health's own model for now.";
export const ROUTE_UNSUPPORTED =
  "This hospital's answers come from a cloud provider, so follow-ups and requests for details can't be switched on. Choose Off or Trial only. Nothing was saved.";
export const CONFLICT =
  "Someone changed this hospital's settings just now. We've loaded the latest; check your changes and save again. Nothing was saved.";
export const NO_SETTINGS =
  "This hospital's admin hasn't saved its settings yet, so the defaults apply. Its limits can be changed once they have.";
export const CODE_NEEDED =
  "Saving needs your two-step code: this raises the position, a limit or a ceiling.";
export const NO_CODE =
  "No code needed: this only lowers. It applies from the next question.";
const NONE = "none";

/** The section on a hospital's page. */
export function InteractiveSection({ hospital }: { hospital: Hospital }) {
  const { user } = useAuth();
  const q = useInteractive(hospital.id);
  const [editing, setEditing] = useState(false);
  const [gone, setGone] = useState(false);
  const canEdit = isPlatformAdmin(user) && hospital.status !== "removed";
  const d = q.data;

  let body: ReactNode;
  if (gone)
    body = (
      <Banner
        tone="warn"
        title={platformError(new ApiError(404, "not_found")).title}
      />
    );
  else if (d)
    body = editing ? (
      <EditForm
        hospital={hospital}
        current={d}
        onDone={() => setEditing(false)}
        onGone={() => {
          setEditing(false);
          setGone(true);
        }}
      />
    ) : (
      <ReadView current={d} />
    );
  // A core before 1.51.0 has no such route: a calm note, not a failure.
  else if (q.isError && isNotSwitchedOn(q.error))
    body = <NotAvailable what="follow-up questions" />;
  else if (q.isError)
    body = (
      <CouldntLoad
        what="follow-up questions"
        onRetry={() => void q.refetch()}
      />
    );
  else body = <Loading label="Loading follow-up questions" />;

  return (
    <Section
      title={IC_SECTION_TITLE}
      action={
        canEdit && d && !editing && !gone ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            Change
          </Button>
        ) : undefined
      }
    >
      {body}
    </Section>
  );
}

/** The status line: what's in force, and why when it differs. */
export function statusWords(d: HospitalInteractive): string {
  if (d.effective_position === "off") return "Off";
  if (!d.available) return "Off: switched off for this deployment";
  if (d.effective_position !== d.position)
    return `${POSITION_LABEL[d.effective_position]}, because of the cloud provider`;
  return POSITION_LABEL[d.effective_position];
}

const ceilingWords = (c: number | null) => (c === null ? "No ceiling" : `${c}`);

function ReadView({ current: d }: { current: HospitalInteractive }) {
  const limits = d.limits ?? DEFAULT_LIMITS;
  return (
    <div className="flex flex-col gap-3 text-[13.5px]">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[160px_1fr]">
        <dt className="text-ink-3">In force</dt>
        <dd>{statusWords(d)}</dd>
        <dt className="text-ink-3">Set to</dt>
        <dd>{POSITION_LABEL[d.position]}</dd>
      </dl>
      {d.cloud_route && d.effective_position !== d.position && (
        <p className="text-[13px] text-ink-2">{CLOUD_CAPPED}</p>
      )}
      <table className="w-full text-left text-[13px]">
        <caption className="sr-only">Limits</caption>
        <thead className="text-ink-3">
          <tr>
            <th scope="col" className="py-1 pr-3 font-normal">
              Limit
            </th>
            <th scope="col" className="py-1 pr-3 font-normal">
              Hospital&apos;s choice
            </th>
            <th scope="col" className="py-1 pr-3 font-normal">
              Ceiling
            </th>
            <th scope="col" className="py-1 font-normal">
              In force
            </th>
          </tr>
        </thead>
        <tbody>
          {LIMITS.map((k) => (
            <tr key={k} className="border-t border-line">
              <th scope="row" className="py-1.5 pr-3 font-normal">
                {LIMIT_LABEL[k]}
              </th>
              <td className="py-1.5 pr-3">
                {d.limits ? limits[k] : `${limits[k]} (default)`}
              </td>
              <td className="py-1.5 pr-3">{ceilingWords(d.ceilings[k])}</td>
              <td className="py-1.5 font-semibold">{d.effective[k]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What the form changes against what's stored; null when nothing. */
export function interactiveChange(
  cur: HospitalInteractive,
  position: InteractivePosition,
  limits: InteractiveLimits,
  ceilings: InteractiveCeilings,
): InteractiveIn | null {
  const b: InteractiveIn = {};
  if (position !== cur.position) b.position = position;
  if (cur.limits && cur.settings_version !== null) {
    const l: Partial<InteractiveLimits> = {};
    for (const k of LIMITS) if (limits[k] !== cur.limits[k]) l[k] = limits[k];
    if (Object.keys(l).length) {
      b.limits = l;
      b.settings_version = cur.settings_version;
    }
  }
  const c: Partial<InteractiveCeilings> = {};
  for (const k of LIMITS)
    if (ceilings[k] !== cur.ceilings[k]) c[k] = ceilings[k];
  if (Object.keys(c).length) b.ceilings = c;
  return Object.keys(b).length ? b : null;
}

function EditForm({
  hospital,
  current: cur,
  onDone,
  onGone,
}: {
  hospital: Hospital;
  current: HospitalInteractive;
  onDone(): void;
  onGone(): void;
}) {
  const id = useId();
  const toast = useToast();
  const net = useNeedsConnection(`${id}-offline`);
  const save = useStepUpCall(useSetInteractive(hospital.id));
  const [position, setPosition] = useState<InteractivePosition>(cur.position);
  const [limits, setLimits] = useState<InteractiveLimits>(
    cur.limits ?? DEFAULT_LIMITS,
  );
  const [ceilings, setCeilings] = useState<InteractiveCeilings>(cur.ceilings);
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, setAsking] = useState<InteractiveIn | null>(null);

  const change = interactiveChange(cur, position, limits, ceilings);
  const needsCode = change !== null && raises(cur, change);

  const close = () => {
    setAsking(null);
    save.clear();
  };
  const send = (b: InteractiveIn, withCode: boolean) =>
    save.run(b, {
      onSuccess: () => {
        close();
        toast.show({
          title: "Follow-up questions saved",
          tone: "ok",
          live: "polite",
        });
        onDone();
      },
      onError: (err) => {
        if (!(err instanceof ApiError)) return false;
        if (err.code === "route_unsupported") {
          close();
          setFailure(ROUTE_UNSUPPORTED);
          return true;
        }
        if (err.code === "conflict") {
          close();
          setFailure(CONFLICT);
          return true;
        }
        if (err.code === "not_found") {
          close();
          onGone();
          return true;
        }
        // Core counts it as a raise after all: ask for the code.
        if (err.code === "mfa_required" && !withCode) {
          save.clear();
          setAsking(b);
          return true;
        }
        if (err.code === "validation_failed" && err.status === 422) {
          close();
          setFailure("Check the details and try again. Nothing was saved.");
          return true;
        }
        return false;
      },
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (net.offline || save.busy) return;
    setFailure(null);
    if (!change) return onDone();
    if (needsCode) return setAsking(change);
    send(change, false);
  };
  const confirm = (input: StepUpInput) => {
    if (asking) send({ ...asking, ...codeOf(input) }, true);
  };

  const above = (p: InteractivePosition) =>
    cur.cloud_route && (p === "clarify" || p === "clarify_and_follow_ups");
  const shownError = !asking && save.error ? platformError(save.error) : null;

  return (
    <>
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        {failure && <Banner tone="bad" title={failure} />}
        {shownError && (
          <Banner tone="bad" title={shownError.title}>
            {shownError.body && <p>{shownError.body}</p>}
          </Banner>
        )}
        <div>
          <label
            htmlFor={`${id}-position`}
            className="mb-1.5 block text-[12.5px] text-ink-2"
          >
            Position
          </label>
          <select
            id={`${id}-position`}
            value={position}
            aria-describedby={cur.cloud_route ? `${id}-cloud` : undefined}
            onChange={(e) => {
              setFailure(null);
              setPosition(e.target.value as InteractivePosition);
            }}
            className={inputClass}
          >
            {cur.choices.positions.map((p) => (
              <option
                key={p}
                value={p}
                disabled={above(p) && p !== cur.position}
              >
                {above(p)
                  ? `${POSITION_LABEL[p]} (not with a cloud provider)`
                  : POSITION_LABEL[p]}
              </option>
            ))}
          </select>
          {cur.cloud_route && (
            <p id={`${id}-cloud`} className="mt-1 text-[12px] text-ink-3">
              {CLOUD_CAPPED}
            </p>
          )}
        </div>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-[13px] font-semibold">
            The hospital&apos;s limits
          </legend>
          {!cur.limits && (
            <p className="text-[12.5px] text-ink-3">{NO_SETTINGS}</p>
          )}
          {LIMITS.map((k) => (
            <div key={k}>
              <label
                htmlFor={`${id}-l-${k}`}
                className="mb-1.5 block text-[12.5px] text-ink-2"
              >
                {LIMIT_LABEL[k]}
              </label>
              <select
                id={`${id}-l-${k}`}
                value={limits[k]}
                disabled={!cur.limits}
                onChange={(e) => {
                  setFailure(null);
                  setLimits((l) => ({ ...l, [k]: Number(e.target.value) }));
                }}
                className={inputClass}
              >
                {cur.choices[k].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-[13px] font-semibold">
            Ceilings the hospital&apos;s admin can&apos;t go above
          </legend>
          {LIMITS.map((k) => (
            <div key={k}>
              <label
                htmlFor={`${id}-c-${k}`}
                className="mb-1.5 block text-[12.5px] text-ink-2"
              >
                {`Ceiling: ${LIMIT_LABEL[k].toLowerCase()}`}
              </label>
              <select
                id={`${id}-c-${k}`}
                value={ceilings[k] === null ? NONE : String(ceilings[k])}
                onChange={(e) => {
                  setFailure(null);
                  const v = e.target.value;
                  setCeilings((c) => ({
                    ...c,
                    [k]: v === NONE ? null : Number(v),
                  }));
                }}
                className={inputClass}
              >
                <option value={NONE}>No ceiling</option>
                {cur.choices[k].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </fieldset>

        {change && (
          <p role="status" className="text-[13px] text-ink-2">
            {needsCode ? CODE_NEEDED : NO_CODE}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button
            type="submit"
            {...net.props}
            disabled={net.offline || save.busy}
          >
            {save.busy && !asking ? "Saving…" : "Save"}
          </Button>
        </div>
        <OfflineNote id={`${id}-offline`} />
      </form>
      <StepUpDialog
        open={!!asking}
        title="Raise follow-up questions?"
        intro={
          <p>{`This raises the position, a limit or a ceiling for ${hospital.name}, so it needs your two-step code. It applies from the next question.`}</p>
        }
        confirmLabel="Save"
        tone="primary"
        busy={save.busy}
        error={save.error}
        onClose={close}
        onConfirm={confirm}
      />
    </>
  );
}

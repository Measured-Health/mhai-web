"use client";
import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ClipboardList } from "lucide-react";
import { Button } from "@mhai/ui/button";
import {
  buildClarificationTurn,
  emptyItem,
  type ItemState,
} from "@/lib/thread/clarify-form";
import type { ClarItem, Clarification } from "@/lib/thread/read";
import type { TurnCreateIn } from "@/lib/api/thread-contract";

import { CANT_SHOW, CLARIFY_TITLE } from "@/lib/thread/wording";
export { CANT_SHOW, CLARIFY_TITLE };

const BOX =
  "min-h-11 rounded-[10px] border border-line bg-white px-3 text-[14px] focus-visible:outline-2 focus-visible:outline-mint-deep aria-[invalid=true]:border-bad";
const LABEL = "text-[13px] text-ink-2";

/** What happened to the last Submit details, as the card shows it. */
export type ClarifySent = "sent" | "queued_here" | null;

export const WAITING_HERE_TEXT =
  "Your details are saved on this device and will be sent when the connection allows.";
export const SENT_TEXT = "Details sent. MHAI is answering with them.";

/**
 * A request for details (design §4.3): our own catalogue wording, one item
 * per requested code, each with "Not available". Never a confidence level,
 * an answer area, evidence, or anything a model wrote.
 *
 * Problems are listed once, in one summary alert; each field carries
 * `aria-invalid` and points at its own message. After Submit details the
 * focus goes to the first field to fix, to the summary when the server
 * refused (or the consultation was reloaded), and to the status line once
 * the details are sent or saved on this device.
 */
export function ClarifyCard({
  clarification,
  canAnswer,
  sending,
  sendError,
  sent = null,
  waitingHere = false,
  onSubmit,
  onRate,
  rating,
}: {
  clarification: Clarification | null;
  /** The thread takes this answer now (open, and this is the latest turn). */
  canAnswer: boolean;
  sending: boolean;
  /** Plain words when the last Submit details wasn't accepted. */
  sendError: string | null;
  /** The last Submit details reached the server, or waits on this device. */
  sent?: ClarifySent;
  /** A turn of this consultation waits in the outbox: nothing more can be sent. */
  waitingHere?: boolean;
  onSubmit(turn: TurnCreateIn): void;
  onRate(rating: "needed" | "not_needed"): void;
  rating: { pending: boolean; failed: boolean };
}) {
  const formId = useId();
  const items = clarification?.items ?? null;
  const [states, setStates] = useState<Record<string, ItemState>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const summaryRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const set = (item: ClarItem, p: Partial<ItemState>) => {
    setStates((s) => ({
      ...s,
      [item.code]: { ...(s[item.code] ?? emptyItem(item.input)), ...p },
    }));
    setErrors((e) => {
      const next = { ...e };
      delete next[item.code];
      return next;
    });
  };
  const answered = clarification?.answered === true;
  const locked = !canAnswer || answered || sending || waitingHere;
  const problems = (items ?? []).filter((i) => errors[i.code]);
  const errId = (code: string) => `${formId}-${code}-err`;

  // A refusal from the server (including "reloaded: answer again"): the
  // summary takes the focus, on this render or the first after a reload.
  useEffect(() => {
    if (sendError) summaryRef.current?.focus();
  }, [sendError]);
  // Sent, or saved on this device: the status line takes the focus.
  const statusText =
    waitingHere || sent === "queued_here"
      ? WAITING_HERE_TEXT
      : sent === "sent"
        ? SENT_TEXT
        : null;
  useEffect(() => {
    if (sent) statusRef.current?.focus();
  }, [sent]);

  return (
    <section
      aria-label={CLARIFY_TITLE}
      className="card-v3 reveal mx-auto max-w-[700px] px-5 py-6 md:px-[26px]"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden
          className="grid size-9 place-items-center rounded-[12px] bg-lilac text-bloom"
        >
          <ClipboardList className="size-5" />
        </span>
        <h2 className="font-display text-[24px] font-black leading-tight">
          {CLARIFY_TITLE}
        </h2>
      </div>
      {!items ? (
        <p className="mt-3 text-[14px] text-ink-3">{CANT_SHOW}</p>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!clarification || locked) return;
            const r = buildClarificationTurn(clarification.id, items, states);
            if (!r.ok) {
              // Rendered now, so the invalid fields can take the focus.
              flushSync(() => setErrors(r.errors));
              // The first item to fix takes the focus; the summary lists all.
              const first = items.find((i) => r.errors[i.code]);
              const el =
                first &&
                document.querySelector<HTMLElement>(
                  `[data-clarify="${first.code}"] [aria-invalid="true"]:not([disabled])`,
                );
              if (el) el.focus();
              else summaryRef.current?.focus();
              return;
            }
            setErrors({});
            onSubmit(r.turn);
          }}
        >
          <div
            ref={summaryRef}
            role="alert"
            tabIndex={-1}
            aria-label={
              problems.length > 0 || sendError ? "Details not sent" : undefined
            }
            className="outline-none focus-visible:outline-2 focus-visible:outline-mint-deep"
          >
            {(problems.length > 0 || sendError) && (
              <div className="mt-4 rounded-2xl border border-bad-line bg-bad-wash px-4 py-3.5 text-[13.5px] text-bad-deep">
                <b className="block text-sm">Details not sent</b>
                {sendError && <p>{sendError}</p>}
                {problems.length > 0 && (
                  <>
                    <p>
                      {problems.length === 1
                        ? "Check 1 item:"
                        : `Check ${problems.length} items:`}
                    </p>
                    <ul className="mt-1 list-disc pl-5">
                      {problems.map((i) => (
                        <li key={i.code}>
                          {i.label}: {errors[i.code]}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
          </div>
          <ul className="mt-4 space-y-5">
            {items.map((item) => (
              <ClarifyItem
                key={item.code}
                item={item}
                state={states[item.code] ?? emptyItem(item.input)}
                error={errors[item.code] ?? null}
                errId={errId(item.code)}
                disabled={locked}
                onChange={(p) => set(item, p)}
              />
            ))}
          </ul>
          {statusText && !answered && (
            <p
              ref={statusRef}
              role="status"
              tabIndex={-1}
              className="mt-5 text-[13px] text-ink-2 outline-none focus-visible:outline-2 focus-visible:outline-mint-deep"
            >
              {statusText}
            </p>
          )}
          {answered ? (
            <p className="mt-5 text-[13px] text-ink-3">
              Details sent. MHAI used them for the answer below.
            </p>
          ) : statusText ? null : canAnswer ? (
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={sending}>
                {sending ? "Sending…" : "Submit details"}
              </Button>
              <p className="text-[12.5px] text-ink-3">
                MHAI then answers your question with these details.
              </p>
            </div>
          ) : (
            <p className="mt-5 text-[13px] text-ink-3">
              These details can no longer be sent in this consultation.
            </p>
          )}
        </form>
      )}
      {clarification && (
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-[13px] text-ink-2">
          <span id={`rate-${clarification.id}`}>Was this needed?</span>
          <div
            role="group"
            aria-labelledby={`rate-${clarification.id}`}
            className="flex gap-2"
          >
            {(["needed", "not_needed"] as const).map((r) => (
              <Button
                key={r}
                size="sm"
                variant={clarification.rating === r ? "soft" : "ghost"}
                aria-pressed={clarification.rating === r}
                disabled={rating.pending}
                onClick={() => onRate(r)}
              >
                {r === "needed" ? "Yes" : "No"}
              </Button>
            ))}
          </div>
          {rating.failed && (
            <span role="status" className="text-bad">
              Couldn&apos;t save your answer. Try again.
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function ClarifyItem({
  item,
  state,
  error,
  errId,
  disabled,
  onChange,
}: {
  item: ClarItem;
  state: ItemState;
  error: string | null;
  errId: string;
  disabled: boolean;
  onChange(p: Partial<ItemState>): void;
}) {
  const id = useId();
  const off = disabled || state.unavailable;
  const described = error ? `${id}-why ${errId}` : `${id}-why`;
  // Every control of an item with a problem says so, and points at it.
  const invalid = {
    "aria-invalid": error ? true : undefined,
    "aria-describedby": described,
  } as const;
  const value = (k: string, v: string) =>
    onChange({ values: { ...state.values, [k]: v } });
  const input = item.input;
  return (
    <li data-clarify={item.code}>
      <fieldset aria-describedby={described} disabled={disabled}>
        <legend className="text-[15px] font-semibold">{item.label}</legend>
        <p id={`${id}-why`} className="mb-2 text-[12.5px] text-ink-3">
          {item.reason}
        </p>
        {input.type === "number" && (
          <label className="flex items-center gap-2">
            <span className="sr-only">{item.label}</span>
            <input
              type="number"
              inputMode="decimal"
              min={input.min}
              max={input.max}
              step={input.step ?? "any"}
              className={`${BOX} w-32`}
              value={state.values.value ?? ""}
              disabled={off}
              {...invalid}
              onChange={(e) => value("value", e.target.value)}
            />
            {input.unit && <span className={LABEL}>{input.unit}</span>}
          </label>
        )}
        {input.type === "age" && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              <span className="sr-only">{item.label}</span>
              <input
                type="number"
                inputMode="decimal"
                min={0}
                className={`${BOX} w-28`}
                value={state.values.value ?? ""}
                disabled={off}
                {...invalid}
                onChange={(e) => value("value", e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="sr-only">Unit</span>
              <select
                className={BOX}
                value={state.values.unit ?? ""}
                disabled={off}
                {...invalid}
                onChange={(e) => value("unit", e.target.value)}
              >
                {input.units.length > 1 && <option value="">Unit…</option>}
                {input.units.map((u) => (
                  <option key={u.unit} value={u.unit}>
                    {u.unit}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {input.type === "choice" && (
          <div className="flex flex-col gap-1.5">
            {input.choices.map((c) => (
              <label key={c.value} className="flex min-h-9 items-center gap-2">
                <input
                  type="radio"
                  name={`${id}-choice`}
                  value={c.value}
                  checked={state.values.value === c.value}
                  disabled={off}
                  {...invalid}
                  onChange={() => value("value", c.value)}
                />
                <span className="text-[14px]">{c.label}</span>
              </label>
            ))}
            {input.extra && state.values.value === input.extra.when && (
              <label className="ml-6 flex items-center gap-2">
                <span className={LABEL}>
                  {input.extra.label}
                  {input.extra.required ? "" : " (if known)"}
                </span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={input.extra.min}
                  max={input.extra.max}
                  step={1}
                  className={`${BOX} w-24`}
                  value={state.values[input.extra.key] ?? ""}
                  disabled={off}
                  {...invalid}
                  onChange={(e) => value(input.extra!.key, e.target.value)}
                />
              </label>
            )}
          </div>
        )}
        {input.type === "checklist" && (
          <div className="flex flex-col gap-1.5">
            {[...input.choices, input.none].map((c) => {
              const none = c.value === input.none.value;
              return (
                <label
                  key={c.value}
                  className={`flex min-h-9 items-center gap-2 ${none ? "mt-1 border-t border-line pt-2" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={state.ticked.includes(c.value)}
                    disabled={off}
                    {...invalid}
                    onChange={(e) => {
                      // "None of these" stands alone; a sign clears it.
                      const t = e.target.checked
                        ? none
                          ? [c.value]
                          : [
                              ...state.ticked.filter(
                                (v) => v !== input.none.value,
                              ),
                              c.value,
                            ]
                        : state.ticked.filter((v) => v !== c.value);
                      onChange({ ticked: t });
                    }}
                  />
                  <span className="text-[14px]">{c.label}</span>
                </label>
              );
            })}
          </div>
        )}
        {input.type === "fields" && (
          <div className="grid gap-2 sm:grid-cols-2">
            {input.fields.map((f) => (
              <label key={f.key} className="flex flex-col gap-1">
                <span className={LABEL}>
                  {f.label}
                  {f.kind === "number" && f.unit ? ` (${f.unit})` : ""}
                </span>
                {f.kind === "number" ? (
                  <input
                    type="number"
                    inputMode="decimal"
                    min={f.min}
                    max={f.max}
                    step={f.step ?? "any"}
                    className={BOX}
                    value={state.values[f.key] ?? ""}
                    disabled={off}
                    {...invalid}
                    onChange={(e) => value(f.key, e.target.value)}
                  />
                ) : (
                  <select
                    className={BOX}
                    value={state.values[f.key] ?? ""}
                    disabled={off}
                    {...invalid}
                    onChange={(e) => value(f.key, e.target.value)}
                  >
                    <option value="">Not given</option>
                    {f.choices.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            ))}
            {input.minFilled > 1 && (
              <p className="text-[12px] text-ink-3 sm:col-span-2">
                Fill in at least {input.minFilled}.
              </p>
            )}
          </div>
        )}
        <label className="mt-2 flex min-h-9 items-center gap-2 text-[13.5px] text-ink-2">
          <input
            type="checkbox"
            checked={state.unavailable}
            {...invalid}
            onChange={(e) => onChange({ unavailable: e.target.checked })}
          />
          Not available
        </label>
        {error && (
          <p id={errId} className="mt-1 text-[12.5px] text-bad">
            {error}
          </p>
        )}
      </fieldset>
    </li>
  );
}

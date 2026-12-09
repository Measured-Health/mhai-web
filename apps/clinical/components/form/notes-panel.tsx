"use client";
import { useEffect, useId, useRef, useState, type Ref } from "react";
import { ClipboardPaste, PencilLine } from "lucide-react";
import { ApiError, RateLimitedError } from "@mhai/api-client/errors";
import { useOnline } from "@mhai/ui/hooks/use-online";
import { Button } from "@mhai/ui/button";
import { cn } from "@mhai/ui/cn";
import { getNotesClient } from "@/lib/api/notes";
import {
  NOTES_MAX,
  notesLength,
  type NotesExtract,
  type NotesSpan,
} from "@/lib/api/notes-schema";
import {
  FIELD_LABEL,
  NOTES_FIELD_LABEL,
  notesPieces,
  type Filled,
} from "@/lib/notes/fill";

// "Paste your clinical notes" (core design 2026-12-08, §4): the clinician
// pastes notes in their usual style, MHAI fills the form's empty fields, and
// the clinician checks them with the notes still in view. The notes and the
// reply live in this component's state only: never storage, the draft, the
// outbox, the URL, the title, a log or the query cache. They go when the
// form is sent or discarded (the form remounts) and on sign-out (the page
// unmounts).

export const NOTES_TITLE = "Paste your clinical notes";
export const NOTES_INTRO =
  "Paste or type your notes as you usually write them. MHAI fills the form; you check it before sending.";
export const FILL_LABEL = "Fill the form from my notes";
export const COULDNT_READ =
  "Couldn't read the notes just now. Your notes are still here: fill the form by hand or try again.";
export const TOO_LONG_QUESTION =
  "Your notes are longer than the question box. Shorten them, or move details into Medical history.";
export const TOO_LONG_HISTORY =
  "Your notes are longer than the medical history box. Shorten it before you send.";

type Failure = { title: string; body?: string };

/** What a refusal says, in plain words (never core's codes). */
export function notesFailure(e: unknown, now = Date.now()): Failure | "off" {
  if (
    e instanceof RateLimitedError ||
    (e instanceof ApiError && e.status === 429)
  ) {
    const at = e instanceof RateLimitedError ? e.at : null;
    const s = at === null ? null : Math.max(1, Math.ceil((at - now) / 1000));
    return {
      title: "Too many tries in a short time",
      body:
        s === null
          ? "Try again in a minute. Your notes are still here."
          : `Try again in ${s} second${s === 1 ? "" : "s"}. Your notes are still here.`,
    };
  }
  if (e instanceof ApiError) {
    if (e.status === 404) return "off";
    if (e.code === "mfa_required")
      return {
        title: "This needs two-step sign-in",
        body: "Turn on two-step sign-in in your account to fill the form from your notes. You can still fill it in by hand.",
      };
    if (e.status === 403)
      return {
        title: "You can't fill the form from notes",
        body: "Your account can't use this. You can still fill the form in by hand.",
      };
    if (e.status === 422)
      return {
        title: "Couldn't read the notes",
        body: `Check they aren't empty and are ${NOTES_MAX.toLocaleString("en")} characters or fewer.`,
      };
  }
  return { title: COULDNT_READ };
}

const list = (xs: readonly string[]) => [...new Set(xs)].join(", ");

export function NotesPanel({
  onFill,
  onOff,
  active,
}: {
  /** Fills the form's empty fields and says what it did. */
  onFill(x: NotesExtract): Filled;
  /** Core says it's off (404): the box goes for the rest of the sign-in. */
  onOff(): void;
  /** The spans of the form field in focus, highlighted in the notes. */
  active: readonly NotesSpan[];
}) {
  const id = useId();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const [read, setRead] = useState<{ x: NotesExtract; filled: Filled } | null>(
    null,
  );
  const [editing, setEditing] = useState(true);
  const call = useRef(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const review = useRef<HTMLHeadingElement>(null);

  // A reply after unmount (sent, discarded, signed out) is dropped.
  useEffect(() => {
    const c = call;
    return () => {
      c.current++;
    };
  }, []);

  // Rate limited: the button comes back when core said a slot frees.
  useEffect(() => {
    if (waitUntil === null) return;
    const t = setTimeout(
      () => setWaitUntil(null),
      Math.max(0, waitUntil - Date.now()),
    );
    return () => clearTimeout(t);
  }, [waitUntil]);

  const n = notesLength(notes);
  const over = n > NOTES_MAX;
  const empty = notes.trim() === "";
  const blocked = busy || over || empty || !online || waitUntil !== null;

  const fill = async () => {
    if (blocked) return;
    const mine = ++call.current;
    setBusy(true);
    setFailure(null);
    try {
      const x = await getNotesClient().extract(notes);
      if (mine !== call.current) return;
      const filled = onFill(x);
      setRead({ x, filled });
      setEditing(false);
      requestAnimationFrame(() => review.current?.focus());
    } catch (e) {
      if (mine !== call.current) return;
      const f = notesFailure(e);
      if (f === "off") return onOff();
      if (e instanceof RateLimitedError)
        setWaitUntil(e.at ?? Date.now() + 60_000);
      setFailure(f);
      box.current?.focus();
    } finally {
      if (mine === call.current) setBusy(false);
    }
  };

  const describe = [`${id}-intro`, `${id}-count`];
  if (!online) describe.push(`${id}-offline`);
  if (failure) describe.push(`${id}-failure`);

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="card-v3 mb-4 px-5 py-4 md:px-6"
    >
      <h3 id={`${id}-title`} className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center gap-2 text-left text-sm font-semibold"
        >
          <ClipboardPaste aria-hidden className="size-4 text-mint-deep" />
          {NOTES_TITLE}
          <span aria-hidden className="ml-auto text-ink-3">
            {open ? "−" : "＋"}
          </span>
        </button>
      </h3>
      <p id={`${id}-intro`} className="mt-1 text-[12.5px] text-ink-3">
        {NOTES_INTRO}
      </p>
      <div id={`${id}-body`} hidden={!open}>
        {editing || !read ? (
          <div className="mt-3">
            <label
              htmlFor={`${id}-notes`}
              className="mb-1.5 block text-[12.5px] text-ink-2"
            >
              Your notes
            </label>
            <textarea
              ref={box}
              id={`${id}-notes`}
              rows={6}
              value={notes}
              // The browser's own spelling services never see the notes.
              spellCheck={false}
              autoComplete="off"
              aria-invalid={over ? true : undefined}
              aria-describedby={describe.join(" ")}
              onChange={(e) => setNotes(e.target.value)}
              className={cn(
                "w-full rounded-xl border bg-white px-3.5 py-2.5 font-mono text-[13.5px] leading-relaxed outline-none focus:border-mint focus:ring-4 focus:ring-mint/15",
                over ? "border-bad ring-4 ring-bad/10" : "border-lilac-2",
              )}
            />
            <p className="mt-1.5 flex flex-wrap justify-between gap-2 text-xs text-ink-3">
              <span id={`${id}-offline`} hidden={online}>
                Needs a connection.
              </span>
              <span
                id={`${id}-count`}
                className={cn(
                  "ml-auto font-mono tabular",
                  over && "font-semibold text-bad",
                )}
              >
                {n.toLocaleString("en")} / {NOTES_MAX.toLocaleString("en")}
              </span>
            </p>
            {failure && (
              <div
                id={`${id}-failure`}
                role="alert"
                className="mt-2 rounded-xl bg-warn-wash px-3.5 py-2.5 text-[13px] text-warn-deep"
              >
                <b>{failure.title}</b>
                {failure.body && <p>{failure.body}</p>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                size="sm"
                disabled={blocked}
                onClick={() => void fill()}
              >
                {busy ? "Reading your notes…" : FILL_LABEL}
              </Button>
              {read && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing(false)}
                >
                  Back to what MHAI read
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Review
            id={id}
            x={read.x}
            filled={read.filled}
            active={active}
            headingRef={review}
            onEdit={() => {
              setEditing(true);
              requestAnimationFrame(() => box.current?.focus());
            }}
          />
        )}
      </div>
    </section>
  );
}

function Review({
  id,
  x,
  filled,
  active,
  headingRef,
  onEdit,
}: {
  id: string;
  x: NotesExtract;
  filled: Filled;
  active: readonly NotesSpan[];
  headingRef: Ref<HTMLHeadingElement>;
  onEdit(): void;
}) {
  const marked = Object.values(filled.spans).flat();
  const pieces = notesPieces(x.masked_notes, marked, active);
  const notFound = x.not_found
    .filter((k) => k !== "negatives")
    .map((k) => NOTES_FIELD_LABEL[k]);
  const unknown = x.abbreviations.unread
    .filter((u) => u.reason === "unknown")
    .map((u) => u.text);
  const unlikely = x.abbreviations.unread
    .filter((u) => u.reason === "implausible")
    .map((u) => u.text);
  const ambiguous = [
    ...new Map(x.abbreviations.ambiguous.map((a) => [a.text, a])).values(),
  ];
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4
          ref={headingRef}
          tabIndex={-1}
          className="text-[13px] font-semibold outline-none"
        >
          Your notes as MHAI read them
        </h4>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={onEdit}
        >
          <PencilLine aria-hidden className="size-4" />
          Edit notes
        </Button>
      </div>
      <p className="mt-1 text-xs text-ink-3">
        Names, phone and record numbers and dates are hidden. Underlined text
        filled the form.
      </p>
      <p
        aria-label="Your notes as MHAI read them"
        className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-xl border border-lilac-2 bg-bg px-3.5 py-2.5 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]"
      >
        {pieces.map((p, i) =>
          p.marked || p.active ? (
            <mark
              key={i}
              className={cn(
                "bg-transparent text-inherit underline decoration-mint decoration-2 underline-offset-4",
                p.active && "rounded bg-mint-wash",
              )}
            >
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </p>
      <ul
        id={`${id}-review`}
        role="status"
        className="mt-3 flex flex-col gap-1.5 text-[13px]"
      >
        <li>
          {filled.filled.length
            ? `Filled from your notes: ${list(filled.filled.map((f) => FIELD_LABEL[f]))}. Check each one in the form.`
            : "Nothing new was filled in. Check the form against your notes."}
        </li>
        {notFound.length > 0 && (
          <li>Not found in your notes: {list(notFound)}.</li>
        )}
        {x.conflicts.map((k) => (
          <li key={`c-${k}`} className="text-warn-deep">
            Your notes give more than one {NOTES_FIELD_LABEL[k].toLowerCase()}.
            Fill it in by hand.
          </li>
        ))}
        {filled.conflicts.map((c) => (
          <li key={`f-${c.field}`} className="text-warn-deep">
            Your notes say {c.notes}; the form says {c.form}. The form keeps{" "}
            {c.form}.
          </li>
        ))}
        {filled.kept.length > 0 && (
          <li>
            Already in the form, kept as you typed it:{" "}
            {list(filled.kept.map((f) => FIELD_LABEL[f]))}.
          </li>
        )}
        {filled.tooLong.includes("question") && (
          <li className="text-warn-deep">{TOO_LONG_QUESTION}</li>
        )}
        {filled.tooLong.includes("history") && (
          <li className="text-warn-deep">{TOO_LONG_HISTORY}</li>
        )}
      </ul>
      {(unknown.length > 0 || unlikely.length > 0 || ambiguous.length > 0) && (
        <div className="mt-3 rounded-xl bg-warn-wash px-3.5 py-2.5 text-[13px] text-warn-deep">
          {unknown.length > 0 && (
            <p>
              Couldn&apos;t read these abbreviations: {list(unknown)}. Check
              them in the form.
            </p>
          )}
          {unlikely.length > 0 && (
            <p>
              Couldn&apos;t read these values: {list(unlikely)}. They
              aren&apos;t likely values, so they weren&apos;t filled in.
            </p>
          )}
          {ambiguous.length > 0 && (
            <>
              <p>These could mean more than one thing. Check them:</p>
              <ul className="mt-1 flex flex-wrap gap-1.5">
                {ambiguous.map((a) => (
                  <li
                    key={a.text}
                    className="rounded-full bg-white px-2.5 py-1 text-[12px]"
                  >
                    {a.text}: {a.meanings.join(" or ")}?
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getDraftClient, type DraftClient } from "../api/draft";
import {
  fromDraftFields,
  isEmptyDraft,
  toDraftFields,
  type DraftIn,
} from "../api/draft-schema";
import { useAuth } from "../auth/auth-context";
import { isClinical } from "../auth/types";
import type { FormValues } from "../form-schema";
import type { PatientLink } from "../patient-link";
import { registerDraftFlush, registerDraftSignOut } from "./sign-out";

/** How a patient linked to a kept draft is named: core sends the id only. */
export const KEPT_PATIENT = "The patient you linked";

/** Saves this long after the form last changed. */
export const SAVE_AFTER_MS = 5_000;

/** A draft kept from before the sign-out, waiting for the form. */
export interface Restored {
  values: FormValues;
  /** The linked patient, by id only (`kept`): no name or MRN. */
  patient: PatientLink | null;
}

type Ctx = {
  /** A draft to put back in the form (once), or null. */
  restore: Restored | null;
  /** Takes the waiting draft (the form applies it, or drops it). */
  takeRestore(): Restored | null;
  /** The form changed: saved after SAVE_AFTER_MS, or deleted when emptied. */
  track(values: FormValues, patient: PatientLink | null): void;
  /** Sent, discarded or replaced on purpose: the saved draft goes. */
  discard(): void;
};

const INERT: Ctx = {
  restore: null,
  takeRestore: () => null,
  track: () => {},
  discard: () => {},
};
const DraftCtx = createContext<Ctx>(INERT);

type State = {
  owner: string | null;
  client: DraftClient | null;
  /** Resolves once the first read says whether drafts are on. */
  loaded: Promise<void>;
  on: boolean;
  /** What changed since the last save; null when nothing is unsaved. */
  pending: DraftIn | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Every call, one after another: a late save never lands after a delete. */
  chain: Promise<void>;
  /** The form last held something, so emptying it deletes the draft. */
  held: boolean;
  /**
   * This session is over: nothing waiting on this state is sent, and
   * `abort` has cancelled whatever was on its way (review W1), so nothing
   * of one person's can go out under the next person's session.
   */
  dropped: boolean;
  abort: AbortController;
};

const fresh = (): State => ({
  owner: null,
  client: null,
  loaded: Promise.resolve(),
  on: false,
  pending: null,
  timer: undefined,
  chain: Promise.resolve(),
  held: false,
  dropped: false,
  abort: new AbortController(),
});

/** Ends a state's session: nothing more of it is sent. */
const drop = (st: State) => {
  clearTimeout(st.timer);
  st.dropped = true;
  st.abort.abort();
};

/** How long a sign-out lets its last save or delete run (under the 3 s cap). */
export const SIGN_OUT_GRACE_MS = 2_500;

/**
 * The unsent consultation, kept server-side so it survives an idle or
 * expired sign-out (core 1.49.0, `/me/draft`). Memory only in the browser:
 * never storage, the URL, the title or a log. One draft per person: it is
 * read once at sign-in (and offered to the form), saved SAVE_AFTER_MS after
 * the form last changed and whenever the tab is hidden or the page left,
 * and deleted when the form is sent, discarded or emptied, and on a manual
 * sign-out. A 404 means drafts are switched off: nothing more is sent.
 */
export function DraftProvider({
  children,
  client: given,
}: {
  children: ReactNode;
  /** Tests only: a specific client. */
  client?: DraftClient;
}) {
  const { status, user, steps } = useAuth();
  const owner =
    status === "signed_in" && isClinical(user) && steps.length === 0
      ? (user?.username ?? null)
      : null;
  const [restore, setRestore] = useState<Restored | null>(null);
  const s = useRef<State>(fresh());

  const queue = useCallback((job: (st: State) => Promise<void>) => {
    const st = s.current;
    st.chain = st.chain
      .then(() => st.loaded)
      .then(() => (!st.dropped && st.on ? job(st) : undefined))
      .catch(() => {});
    return st.chain;
  }, []);

  const flush = useCallback(
    (keepalive = false) => {
      const st = s.current;
      clearTimeout(st.timer);
      st.timer = undefined;
      const d = st.pending;
      if (!d || !st.client) return st.chain;
      st.pending = null;
      return queue(async (cur) => {
        try {
          await cur.client!.save(d, { keepalive, signal: cur.abort.signal });
        } catch {
          // Kept for the next try, unless something newer is waiting.
          if (s.current === cur && cur.pending === null) cur.pending = d;
        }
      });
    },
    [queue],
  );

  const remove = useCallback(
    (keepalive = false) => {
      const st = s.current;
      clearTimeout(st.timer);
      st.timer = undefined;
      st.pending = null;
      st.held = false;
      if (!st.client) return st.chain;
      return queue((cur) =>
        cur.client!.remove({ keepalive, signal: cur.abort.signal }),
      );
    },
    [queue],
  );

  // A new person (or none): forget everything, then read their draft.
  useEffect(() => {
    if (s.current.owner === owner) return;
    drop(s.current);
    s.current = fresh();
    setRestore(null);
    if (!owner) return;
    const st = s.current;
    st.owner = owner;
    st.client = given ?? getDraftClient(owner);
    st.loaded = st.client.get({ signal: st.abort.signal }).then(
      (d) => {
        if (s.current !== st) return;
        if (d === "off") return;
        st.on = true;
        if (!d) return;
        st.held = true;
        setRestore({
          values: fromDraftFields(d.fields),
          patient: d.patient_id
            ? { id: d.patient_id, name: KEPT_PATIENT, mrn: null, kept: true }
            : null,
        });
      },
      () => {
        // Couldn't read: still save what is typed from now on.
        if (s.current === st) st.on = true;
      },
    );
  }, [owner, given]);

  // Tab hidden or page left: save now, outliving the page.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") void flush(true);
    };
    const leave = () => void flush(true);
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
    };
  }, [flush]);

  // The session is ending: save, delete or drop, then forget it all.
  useEffect(
    () =>
      registerDraftSignOut(async (why) => {
        const st = s.current;
        if (!st.owner) return;
        const done =
          why === "idle" ? flush() : why === "manual" ? remove() : null;
        // The work queued above still runs, on the old state, while the
        // session works; then the old state is dropped and anything still
        // on its way cancelled, before the session ends.
        s.current = fresh();
        clearTimeout(st.timer);
        setRestore(null);
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          done,
          new Promise<void>((r) => (timer = setTimeout(r, SIGN_OUT_GRACE_MS))),
        ]);
        clearTimeout(timer);
        drop(st);
      }),
    [flush, remove],
  );
  useEffect(() => registerDraftFlush(() => void flush()), [flush]);

  const track = useCallback(
    (values: FormValues, patient: PatientLink | null) => {
      const st = s.current;
      if (!st.owner) return;
      const fields = toDraftFields(values);
      if (isEmptyDraft(fields)) {
        // Emptied after holding something: the saved draft goes too.
        if (st.held) void remove();
        else {
          clearTimeout(st.timer);
          st.pending = null;
        }
        return;
      }
      st.held = true;
      st.pending = { fields, ...(patient ? { patient_id: patient.id } : {}) };
      clearTimeout(st.timer);
      st.timer = setTimeout(() => void flush(), SAVE_AFTER_MS);
    },
    [flush, remove],
  );

  const value = useMemo<Ctx>(
    () => ({
      restore,
      takeRestore: () => {
        const r = restore;
        if (r) setRestore(null);
        return r;
      },
      track,
      discard: () => void remove(),
    }),
    [restore, track, remove],
  );
  return <DraftCtx.Provider value={value}>{children}</DraftCtx.Provider>;
}

/** The draft provider, or an inert one outside it (component tests). */
export const useDraft = () => useContext(DraftCtx);

import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_USER } from "@/tests/auth-wrapper";
import type { DraftClient, DraftRead } from "../api/draft";
import type { DraftIn } from "../api/draft-schema";
import { AuthProvider, useAuth } from "../auth/auth-context";
import { createMockAuthClient } from "../auth/mock";
import { emptyForm, type FormValues } from "../form-schema";
import { SessionProvider } from "../session-store";
import {
  DraftProvider,
  KEPT_PATIENT,
  SAVE_AFTER_MS,
  SIGN_OUT_GRACE_MS,
  useDraft,
} from "./draft-context";
import { flushDraftNow } from "./sign-out";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const TYPED: FormValues = {
  ...emptyForm,
  age: "54",
  question: "Synthetic question about a cough",
};
const PATIENT = {
  id: "6f1c2b01-5e1d-4c3b-9a7e-000000000101",
  name: "Synthetic Patient",
  mrn: "SYN-1",
};

type Call = ["get"] | ["save", DraftIn, boolean] | ["remove", boolean];
/** The signals the client was given, in call order. */
const signals: AbortSignal[] = [];

function fakeClient(read: DraftRead = null) {
  const calls: Call[] = [];
  let release: (() => void) | null = null;
  const client: DraftClient & { calls: Call[]; hold(): void; go(): void } = {
    calls,
    hold() {
      release = null;
      gate = new Promise<void>((r) => (release = r));
    },
    go() {
      release?.();
    },
    async get() {
      calls.push(["get"]);
      return read;
    },
    async save(d, o) {
      if (o?.signal) signals.push(o.signal);
      await gate;
      // A cancelled call never reaches the server.
      if (o?.signal?.aborted) return;
      calls.push(["save", d, Boolean(o?.keepalive)]);
    },
    async remove(o) {
      if (o?.signal?.aborted) return;
      calls.push(["remove", Boolean(o?.keepalive)]);
    },
  };
  let gate: Promise<void> = Promise.resolve();
  return client;
}

let draft: ReturnType<typeof useDraft>;
let auth: ReturnType<typeof useAuth>;
function Probe() {
  const d = useDraft();
  const a = useAuth();
  useEffect(() => {
    draft = d;
    auth = a;
  });
  return null;
}

async function mount(client: DraftClient) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider>
        <AuthProvider client={createMockAuthClient()} initialUser={TEST_USER}>
          <DraftProvider client={client}>
            <Probe />
          </DraftProvider>
        </AuthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await act(async () => {});
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe("DraftProvider", () => {
  it("reads the draft once at sign-in and offers it to the form", async () => {
    const c = fakeClient({
      fields: { ...TYPED, symptoms: [] },
      patient_id: PATIENT.id,
      saved_at: "2026-12-01T10:00:00Z",
      expires_at: "2026-12-02T10:00:00Z",
    });
    await mount(c);
    expect(c.calls).toEqual([["get"]]);
    expect(draft.restore?.values.question).toBe(TYPED.question);
    // The id only: no name or MRN came from core.
    expect(draft.restore?.patient).toEqual({
      id: PATIENT.id,
      name: KEPT_PATIENT,
      mrn: null,
      kept: true,
    });
    let taken: unknown;
    act(() => void (taken = draft.takeRestore()));
    expect(taken).not.toBeNull();
    await settle();
    expect(draft.restore).toBeNull();
  });

  it("saves a few seconds after the last change, with the patient's id only", async () => {
    const c = fakeClient();
    await mount(c);
    act(() => draft.track(TYPED, PATIENT));
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS - 100));
    expect(c.calls.filter((x) => x[0] === "save")).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(200));
    await settle();
    const saves = c.calls.filter((x) => x[0] === "save");
    expect(saves).toHaveLength(1);
    const body = saves[0]![1] as DraftIn;
    expect(body.patient_id).toBe(PATIENT.id);
    expect(JSON.stringify(body)).not.toContain(PATIENT.name);
    expect(JSON.stringify(body)).not.toContain(PATIENT.mrn);
  });

  it("never sends an empty form, and deletes once a held form is emptied", async () => {
    const c = fakeClient();
    await mount(c);
    act(() => draft.track(emptyForm, null));
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS * 2));
    await settle();
    expect(c.calls).toEqual([["get"]]);
    act(() => draft.track(TYPED, null));
    act(() => draft.track(emptyForm, null));
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS * 2));
    await settle();
    expect(c.calls).toEqual([["get"], ["remove", false]]);
  });

  it("a delete never lands before a save already on its way", async () => {
    const c = fakeClient();
    await mount(c);
    c.hold();
    act(() => draft.track(TYPED, null));
    act(() => flushDraftNow());
    act(() => draft.discard());
    await settle();
    expect(c.calls.map((x) => x[0])).toEqual(["get"]);
    c.go();
    await settle();
    expect(c.calls.map((x) => x[0])).toEqual(["get", "save", "remove"]);
  });

  it("saves at once, outliving the page, when the tab is hidden", async () => {
    const c = fakeClient();
    await mount(c);
    act(() => draft.track(TYPED, null));
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    expect(c.calls[1]?.[0]).toBe("save");
    expect(c.calls[1]?.[2]).toBe(true);
  });

  it("switched off (404): nothing is ever saved", async () => {
    const c = fakeClient("off");
    await mount(c);
    act(() => draft.track(TYPED, null));
    act(() => flushDraftNow());
    act(() => draft.discard());
    await settle();
    expect(c.calls).toEqual([["get"]]);
  });

  it("an idle sign-out saves what is unsaved first", async () => {
    const c = fakeClient();
    await mount(c);
    act(() => draft.track(TYPED, null));
    await act(() => auth.signOut("idle"));
    expect(c.calls.map((x) => x[0])).toEqual(["get", "save"]);
    // Nothing of it stays in memory for the next person.
    act(() => draft.track(TYPED, null));
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS * 2));
    await settle();
    expect(c.calls.map((x) => x[0])).toEqual(["get", "save"]);
  });

  it("a manual sign-out deletes the draft; an expired one sends nothing", async () => {
    const manual = fakeClient();
    await mount(manual);
    act(() => draft.track(TYPED, null));
    await act(() => auth.signOut("manual"));
    expect(manual.calls.map((x) => x[0])).toEqual(["get", "remove"]);
  });

  it("an expired sign-out sends nothing", async () => {
    const c = fakeClient();
    await mount(c);
    act(() => draft.track(TYPED, null));
    await act(() => auth.signOut("expired"));
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS * 2));
    await settle();
    expect(c.calls).toEqual([["get"]]);
  });

  it("a stalled save is cancelled at sign-out, and nothing of it goes out under the next person (W1)", async () => {
    signals.length = 0;
    const c = fakeClient();
    await mount(c);
    c.hold();
    act(() => draft.track(TYPED, null));
    act(() => flushDraftNow());
    // A delete waiting behind the stalled save.
    act(() => draft.discard());
    await settle();
    expect(signals).toHaveLength(1); // the save is on its way, stalled
    let out!: Promise<void>;
    act(() => void (out = auth.signOut("idle")));
    await act(async () => vi.advanceTimersByTime(SIGN_OUT_GRACE_MS + 100));
    await act(() => out);
    expect(signals.at(-1)?.aborted).toBe(true);
    // The next person signs in; then the stalled call is let go.
    await act(() => auth.signIn("ada.bello@pilot-hospital.example", "pw"));
    c.go();
    await settle();
    await act(async () => vi.advanceTimersByTime(SAVE_AFTER_MS * 2));
    await settle();
    expect(c.calls.filter((x) => x[0] !== "get")).toEqual([]);
  });
});

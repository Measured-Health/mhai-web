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
import { DraftProvider, SAVE_AFTER_MS, useDraft } from "./draft-context";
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
      await gate;
      calls.push(["save", d, Boolean(o?.keepalive)]);
    },
    async remove(o) {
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
      patient: { id: PATIENT.id, full_name: null, mrn: "SYN-1" },
      patient_removed: false,
      saved_at: "2026-12-01T10:00:00Z",
      expires_at: "2026-12-02T10:00:00Z",
    });
    await mount(c);
    expect(c.calls).toEqual([["get"]]);
    expect(draft.restore?.values.question).toBe(TYPED.question);
    expect(draft.restore?.patient).toEqual({
      id: PATIENT.id,
      name: "Name not recorded",
      mrn: "SYN-1",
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
});

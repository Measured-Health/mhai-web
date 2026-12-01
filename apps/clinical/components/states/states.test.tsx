import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Providers } from "@/app/providers";
import { AuthProvider, useAuth } from "@/lib/auth/auth-context";
import { createMockAuthClient } from "@/lib/auth/mock";
import { AuthError } from "@/lib/auth/types";
import { renderWithAuth, TEST_USER } from "@/tests/auth-wrapper";
import type { QueryCreateIn, Readiness } from "@/lib/api/contract";
import {
  SessionProvider,
  useSession,
  type SessionItem,
} from "@/lib/session-store";
import { AppShell, useShell } from "../shell/app-shell";
import { ToastProvider } from "@mhai/ui/toast";

const push = vi.fn();
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
const readiness = vi.fn(async (): Promise<Readiness> => ({
  ok: true,
  degraded_services: [],
}));
vi.mock("@/lib/api/client", () => ({
  getClient: () => ({ getReadiness: readiness }),
}));

import { DegradedStrip } from "./degraded-strip";
import { FailedView } from "./failed-view";
import { FirstVisit } from "./first-visit";
import { OfflineStrip } from "./offline-strip";
import { SessionGuard, SessionTimeout } from "./session-timeout";
import { SignedOutNotice } from "./signed-out-notice";
import { UnsavedGuard } from "./unsaved-guard";

const ITEM: SessionItem = {
  id: "q1",
  title: "Chest pain, 54 M",
  urgency: "urgent",
  createdAt: 1,
  query: {
    clinical_question: "Central chest pain for 40 min. Likely diagnosis?",
    urgency: "urgent",
    patient_data: { age: 54, sex: "male", symptoms: ["Chest pain"] },
  } satisfies QueryCreateIn,
};
function Seed() {
  const { add } = useSession();
  useEffect(() => add(ITEM), [add]);
  return null;
}
function Count() {
  return <output data-testid="count">{useSession().items.length}</output>;
}

beforeEach(() => {
  push.mockClear();
  replace.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("FailedView", () => {
  it("offers Try again as the main action and keeps inputs via Edit question", async () => {
    const onRetry = vi.fn(),
      onEdit = vi.fn();
    render(<FailedView onRetry={onRetry} onEdit={onEdit} />);
    expect(
      screen.getByRole("heading", { name: "We couldn't complete this one" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Your answers are still here/)).toBeInTheDocument();
    // Memory only (cleared at sign-out), so never claim they are "saved".
    expect(screen.queryByText(/saved/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    await userEvent.click(
      screen.getByRole("button", { name: /Edit question/ }),
    );
    expect(onRetry).toHaveBeenCalled();
    expect(onEdit).toHaveBeenCalled();
  });
  it("explains a stall differently from a failure", () => {
    render(<FailedView stalled onRetry={vi.fn()} onEdit={vi.fn()} />);
    expect(
      screen.getByText(/taking much longer than usual/),
    ).toBeInTheDocument();
  });
});

describe("FailedView retry error", () => {
  it("says so when Try again itself fails", () => {
    render(<FailedView retryError onRetry={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Couldn't send it again/,
    );
  });
});

describe("FirstVisit", () => {
  it("fills the form from an example", async () => {
    const onExample = vi.fn();
    render(
      <FirstVisit name="Dr. Reyes" onStart={vi.fn()} onExample={onExample} />,
    );
    await userEvent.click(
      screen.getByRole("button", { name: /Febrile child/ }),
    );
    expect(onExample).toHaveBeenCalledWith(
      expect.objectContaining({ age: "3", sex: "female" }),
    );
  });
  it("starts an empty consultation", async () => {
    const onStart = vi.fn();
    render(
      <FirstVisit name="Dr. Reyes" onStart={onStart} onExample={vi.fn()} />,
    );
    expect(screen.getByText(/Welcome, Dr. Reyes/)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: /Start a consultation/ }),
    );
    expect(onStart).toHaveBeenCalled();
  });
});

describe("UnsavedGuard", () => {
  it("asks the browser to confirm leaving only when dirty, and writes nothing to storage", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { rerender } = render(<UnsavedGuard dirty={false} />);
    const e1 = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e1);
    expect(e1.defaultPrevented).toBe(false);
    rerender(<UnsavedGuard dirty />);
    const e2 = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e2);
    expect(e2.defaultPrevented).toBe(true);
    rerender(<UnsavedGuard dirty={false} />);
    const e3 = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e3);
    expect(e3.defaultPrevented).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("asks before following an in-app link when dirty; Keep editing is the default", async () => {
    render(
      <>
        <UnsavedGuard dirty />
        <a href="/help">Help</a>
      </>,
    );
    await userEvent.click(screen.getByText("Help"));
    expect(
      screen.getByRole("dialog", { name: "Discard this draft?" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(
      screen.queryByRole("dialog", { name: "Discard this draft?" }),
    ).not.toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("does not intercept links when the form is clean", async () => {
    const seen = vi.fn((e: MouseEvent) => e.preventDefault());
    document.addEventListener("click", seen);
    render(
      <>
        <UnsavedGuard dirty={false} />
        <a href="/help">Help</a>
      </>,
    );
    await userEvent.click(screen.getByText("Help"));
    document.removeEventListener("click", seen);
    expect(seen).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  function Nav({ to }: { to: string }) {
    const { navigate } = useShell();
    return (
      <button type="button" onClick={() => navigate(to)}>
        go {to}
      </button>
    );
  }
  const inShell = (dirty: boolean, onDiscard = vi.fn()) => (
    <Providers>
      <AppShell>
        <Seed />
        <UnsavedGuard dirty={dirty} onDiscard={onDiscard} />
        <Nav to="/c/q9" />
      </AppShell>
    </Providers>
  );

  it("catches the sidebar New consultation and history links mid-draft", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const onDiscard = vi.fn();
    render(inShell(true, onDiscard));

    await userEvent.click(
      screen.getAllByRole("link", { name: /New consultation/ })[0],
    );
    expect(
      screen.getByRole("dialog", { name: "Discard this draft?" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(push).not.toHaveBeenCalled();

    await userEvent.click(
      (await screen.findAllByRole("link", { name: /Chest pain, 54 M/ }))[0],
    );
    expect(
      screen.getByRole("dialog", { name: "Discard this draft?" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/c/q1");
    expect(setItem).not.toHaveBeenCalled();
  });

  it("catches programmatic navigate() mid-draft, and Discard clears the guard first", async () => {
    render(inShell(true));
    await userEvent.click(screen.getByRole("button", { name: "go /c/q9" }));
    expect(
      screen.getByRole("dialog", { name: "Discard this draft?" }),
    ).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(push).toHaveBeenCalledWith("/c/q9");
    // The guard is gone, so a second navigate goes straight through.
    await userEvent.click(screen.getByRole("button", { name: "go /c/q9" }));
    expect(push).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lets navigate() through when the form is clean, and clears the guard on unmount", async () => {
    const { rerender } = render(inShell(false));
    await userEvent.click(screen.getByRole("button", { name: "go /c/q9" }));
    expect(push).toHaveBeenCalledTimes(1);
    rerender(inShell(true));
    await userEvent.click(screen.getByRole("button", { name: "go /c/q9" }));
    expect(push).toHaveBeenCalledTimes(1);
  });
});

describe("UnsavedGuard unmount", () => {
  it("removes its guard when it unmounts", async () => {
    function Host({ on }: { on: boolean }) {
      const { navigate } = useShell();
      return (
        <>
          {on && <UnsavedGuard dirty />}
          <button type="button" onClick={() => navigate("/x")}>
            nav
          </button>
        </>
      );
    }
    const ui = (on: boolean) => (
      <Providers>
        <AppShell>
          <Host on={on} />
        </AppShell>
      </Providers>
    );
    const { rerender } = render(ui(true));
    await userEvent.click(screen.getByRole("button", { name: "nav" }));
    expect(push).not.toHaveBeenCalled();
    rerender(ui(false));
    await userEvent.click(screen.getByRole("button", { name: "nav" }));
    expect(push).toHaveBeenCalledWith("/x");
  });
});

describe("SessionTimeout", () => {
  // Query cache, session and toasts, without the app-wide guard in Providers.
  const Bare = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider>
        <ToastProvider>{children}</ToastProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
  const onSignOut = vi.fn();
  beforeEach(() => onSignOut.mockClear());
  const mount = (props: { warnAfterMs?: number; signOutAfterMs?: number }) =>
    render(
      <Bare>
        <Seed />
        <Count />
        <SessionTimeout {...props} onSignOut={onSignOut} />
      </Bare>,
    );
  const short = { warnAfterMs: 1000, signOutAfterMs: 3000 };
  const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const wake = (ms: number) =>
    act(() => {
      // Time passes with no timer ticks (sleep, frozen or throttled tab).
      vi.setSystemTime(Date.now() + ms);
      document.dispatchEvent(new Event("visibilitychange"));
    });

  it("warns with a countdown, then signs out and clears the session", () => {
    vi.useFakeTimers();
    mount(short);
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    tick(999);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    tick(1);
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
    expect(screen.getByText("0:02")).toBeInTheDocument();
    tick(1000);
    expect(screen.getByText("0:01")).toBeInTheDocument();
    expect(onSignOut).not.toHaveBeenCalled();
    tick(1000);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(onSignOut).toHaveBeenCalled();
    expect(screen.getByText("Signed out for privacy")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Stay signed in restarts the idle period, so the warning comes back later", () => {
    vi.useFakeTimers();
    mount(short);
    tick(1000);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    tick(999);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    tick(1);
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
    expect(screen.getByText("0:02")).toBeInTheDocument();
  });

  it("closing the dialog with Esc (cancel) also restarts the idle period", () => {
    vi.useFakeTimers();
    mount(short);
    tick(1000);
    fireEvent(
      screen.getByRole("dialog", { name: "Still there?" }),
      new Event("cancel", { cancelable: true }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Without a restart the old deadline (3 s) would sign out here.
    tick(2000);
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
  });

  it("signs out at once from Sign out now", () => {
    vi.useFakeTimers();
    mount(short);
    tick(1000);
    fireEvent.click(screen.getByRole("button", { name: "Sign out now" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
    tick(1500);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("signs out immediately on waking after 40 minutes with no ticks", () => {
    vi.useFakeTimers();
    mount({});
    wake(40 * 60_000);
    expect(onSignOut).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("signs out again when a later idle period also expires while asleep", () => {
    vi.useFakeTimers();
    mount({});
    wake(40 * 60_000);
    expect(onSignOut).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event("keydown"));
    });
    wake(40 * 60_000);
    expect(onSignOut).toHaveBeenCalledTimes(2);
  });

  it("on waking after 29 minutes shows the warning with the real time left", () => {
    vi.useFakeTimers();
    mount({});
    wake(29 * 60_000);
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
    expect(screen.getByText("1:00")).toBeInTheDocument();
    expect(screen.getByTestId("count")).toHaveTextContent("1");
    // The page was frozen past the deadline: the next wake signs out.
    wake(61_000);
  });

  // Time jumps with no ticks and no wake event (stalled timers).
  const jump = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it("a keydown after 30 minutes with no ticks signs out instead of restarting", () => {
    vi.useFakeTimers();
    mount({});
    jump(31 * 60_000);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    expect(onSignOut).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Stay signed in after the deadline passed (stale countdown) signs out", () => {
    vi.useFakeTimers();
    mount({});
    wake(29 * 60_000);
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
    jump(2 * 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(onSignOut).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Esc after the deadline passed also signs out", () => {
    vi.useFakeTimers();
    mount({});
    wake(29 * 60_000);
    jump(2 * 60_000);
    fireEvent(
      screen.getByRole("dialog", { name: "Still there?" }),
      new Event("cancel", { cancelable: true }),
    );
    expect(onSignOut).toHaveBeenCalled();
  });

  it("covers every route: Providers (root layout, incl. /print) mounts the guard", () => {
    vi.useFakeTimers();
    render(
      <Providers auth={{ initialUser: TEST_USER }}>
        <Seed />
        <Count />
        <p>print sheet</p>
      </Providers>,
    );
    wake(29 * 60_000);
    expect(
      screen.getByRole("dialog", { name: "Still there?" }),
    ).toBeInTheDocument();
    wake(2 * 60_000);
    expect(replace).toHaveBeenCalledWith("/sign-in");
    expect(screen.getByText("Signed out for privacy")).toBeInTheDocument();
  });
});

describe("SessionGuard", () => {
  it("remounts the page on sign-out so an open draft is dropped", () => {
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    function Draft() {
      const [v, setV] = useState("");
      return (
        <input
          aria-label="draft"
          value={v}
          onChange={(e) => setV(e.target.value)}
        />
      );
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionProvider>
          <ToastProvider>
            <AuthProvider
              client={createMockAuthClient()}
              initialUser={TEST_USER}
            >
              <SessionGuard warnAfterMs={1000} signOutAfterMs={2000}>
                <Draft />
              </SessionGuard>
            </AuthProvider>
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText("draft"), {
      target: { value: "54 M chest pain" },
    });
    for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(1000));
    expect(replace).toHaveBeenCalledWith("/sign-in");
    expect(screen.getByLabelText("draft")).toHaveValue("");
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("SessionGuard timing and keep-alive", () => {
  const flush = () => act(async () => {});
  const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const MIN = 60_000;
  function mountGuard(
    idleMinutes: number | undefined,
    keepAlive?: () => Promise<void>,
  ) {
    const client = createMockAuthClient();
    if (keepAlive) client.keepAlive = keepAlive;
    const auth: { current?: ReturnType<typeof useAuth> } = {};
    function Grab() {
      const a = useAuth();
      useEffect(() => {
        auth.current = a;
      });
      return null;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionProvider>
          <ToastProvider>
            <AuthProvider
              client={client}
              initialUser={{ ...TEST_USER, idleMinutes }}
            >
              <SessionGuard>
                <Grab />
              </SessionGuard>
            </AuthProvider>
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    return () => auth.current!;
  }
  const warning = () => screen.queryByRole("dialog", { name: "Still there?" });

  it("follows the hospital's idle timeout: 120 minutes warns at 118", () => {
    vi.useFakeTimers();
    mountGuard(120);
    tick(118 * MIN - 1000);
    expect(warning()).toBeNull();
    tick(1000);
    expect(warning()).toBeInTheDocument();
    tick(2 * MIN);
    expect(replace).toHaveBeenCalledWith("/sign-in");
  });

  it("a 5-minute hospital warns at 3 and signs out at 5", () => {
    vi.useFakeTimers();
    mountGuard(5);
    tick(3 * MIN);
    expect(warning()).toBeInTheDocument();
    tick(2 * MIN);
    expect(replace).toHaveBeenCalledWith("/sign-in");
  });

  it("an unknown or out-of-range value is the 30-minute default", () => {
    vi.useFakeTimers();
    mountGuard(600);
    tick(28 * MIN - 1000);
    expect(warning()).toBeNull();
    tick(1000);
    expect(warning()).toBeInTheDocument();
  });

  it("tells the server on mount and on activity at most once a minute", async () => {
    vi.useFakeTimers();
    const keepAlive = vi.fn(async () => {});
    mountGuard(60, keepAlive);
    expect(keepAlive).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(window);
    tick(10_000);
    fireEvent.keyDown(window, { key: "a" });
    expect(keepAlive).toHaveBeenCalledTimes(1);
    tick(MIN);
    fireEvent.pointerDown(window);
    await flush();
    expect(keepAlive).toHaveBeenCalledTimes(2);
    // No activity, no calls.
    tick(10 * MIN);
    expect(keepAlive).toHaveBeenCalledTimes(2);
  });

  it("a keep-alive that finds the session over signs out as expired", async () => {
    vi.useFakeTimers();
    const keepAlive = vi.fn(async () => {
      throw new AuthError("session_expired");
    });
    const auth = mountGuard(60, keepAlive);
    await flush();
    await flush();
    expect(auth().status).toBe("signed_out");
    expect(auth().signedOutReason).toBe("expired");
  });

  it("a network failure on keep-alive doesn't sign out", async () => {
    vi.useFakeTimers();
    const keepAlive = vi.fn(async () => {
      throw new AuthError("unavailable");
    });
    const auth = mountGuard(60, keepAlive);
    await flush();
    expect(auth().status).toBe("signed_in");
  });
});

describe("SessionGuard ordering", () => {
  it("never re-mounts the page while still signed in after the idle deadline", () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    function Page() {
      const { status } = useAuth();
      useEffect(() => {
        seen.push(status);
      }, [status]);
      return null;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionProvider>
          <ToastProvider>
            <AuthProvider
              client={createMockAuthClient()}
              initialUser={TEST_USER}
            >
              <SessionGuard warnAfterMs={1000} signOutAfterMs={2000}>
                <Page />
              </SessionGuard>
            </AuthProvider>
          </ToastProvider>
        </SessionProvider>
      </QueryClientProvider>,
    );
    expect(seen).toEqual(["signed_in"]);
    for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(1000));
    expect(replace).toHaveBeenCalledWith("/sign-in");
    // Only the first mount saw signed_in; the remount saw signed_out.
    expect(seen.filter((s) => s === "signed_in")).toHaveLength(1);
    expect(seen.at(-1)).toBe("signed_out");
  });
});

describe("SignedOutNotice", () => {
  it.each([
    ["idle", "Signed out for privacy", /after a period of inactivity/],
    ["manual", "You've signed out", /history was cleared/],
    ["expired", "Your session ended", /Sign in again/],
  ] as const)("explains a %s sign-out", async (why, title, body) => {
    function SignOut() {
      const { signOut } = useAuth();
      return <button onClick={() => void signOut(why)}>out</button>;
    }
    renderWithAuth(
      <>
        <SignOut />
        <SignedOutNotice />
      </>,
    );
    fireEvent.click(screen.getByText("out"));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(body)).toBeInTheDocument();
  });
});

describe("OfflineStrip", () => {
  it("shows only while the browser is offline", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    render(<OfflineStrip />);
    expect(screen.queryByText(/You're offline/)).not.toBeInTheDocument();
    online.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByRole("status")).toHaveTextContent(/You're offline/);
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(screen.queryByText(/You're offline/)).not.toBeInTheDocument();
  });
});

describe("DegradedStrip", () => {
  it("warns when the service reports it is not fully ready", async () => {
    readiness.mockResolvedValueOnce({
      ok: false,
      degraded_services: ["retrieval"],
    });
    render(
      <Providers>
        <DegradedStrip />
      </Providers>,
    );
    expect(
      await screen.findByText(/Some services are running slowly/),
    ).toBeInTheDocument();
  });
  it("stays hidden when everything is ready", async () => {
    render(
      <Providers>
        <DegradedStrip />
      </Providers>,
    );
    await act(async () => {});
    expect(readiness).toHaveBeenCalled();
    expect(
      screen.queryByText(/Some services are running slowly/),
    ).not.toBeInTheDocument();
  });
});

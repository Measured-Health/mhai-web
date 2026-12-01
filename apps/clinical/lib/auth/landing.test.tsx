import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "../session-store";
import { AuthProvider, afterSignIn, useAuth } from "./auth-context";
import { createMockAuthClient } from "./mock";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

let api: ReturnType<typeof useAuth>;
function Probe() {
  const a = useAuth();
  useEffect(() => {
    api = a;
  });
  return null;
}

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider>
        <AuthProvider client={createMockAuthClient()} initialUser={null}>
          <Probe />
        </AuthProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );

const at = (path: string) => window.history.replaceState(null, "", path);
afterEach(() => at("/"));

describe("back to the page they were on, after an idle sign-out", () => {
  it("the same person lands on the page they were on", async () => {
    mount();
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    at("/c/q_42");
    await act(() => api.signOut("idle"));
    at("/sign-in");
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    expect(api.landing).toBe("/c/q_42");
    expect(afterSignIn(api)).toBe("/c/q_42");
    act(() => api.clearLanding());
    expect(afterSignIn(api)).toBe("/");
  });

  it("another person goes home", async () => {
    mount();
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    at("/c/q_42");
    await act(() => api.signOut("expired"));
    await act(() => api.signIn("ada.bello@pilot-hospital.example", "pw"));
    expect(api.landing).toBeNull();
    expect(afterSignIn(api)).toBe("/");
  });

  it("a manual sign-out, or a page off the list, goes home", async () => {
    mount();
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    at("/c/q_42");
    await act(() => api.signOut("manual"));
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    expect(api.landing).toBeNull();
    at("/print/q_42");
    await act(() => api.signOut("idle"));
    await act(() => api.signIn("sam.okafor@pilot-hospital.example", "pw"));
    expect(api.landing).toBeNull();
  });
});

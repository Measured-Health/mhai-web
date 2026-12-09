import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetPlatformClientForTests,
  __setPlatformClientForTests,
} from "@/lib/api/client";
import type { PlatformClient } from "@/lib/api/contract";
import { createMockPlatform } from "@/lib/api/mock";
import { createStepUp, MOCK_CODE } from "@/lib/api/step-up";
import { ADA, AMARA, renderWithAuth } from "@/tests/render";
import { NotesInputSection } from "./notes-input-section";

vi.mock("next/navigation", () => ({
  usePathname: () => "/hospitals/h_hilltop",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

// A hospital's "Paste your clinical notes" switch (core 1.54.0).
let api: PlatformClient;
let who: string;
let qc: QueryClient;
beforeEach(() => {
  who = ADA.email;
  api = createMockPlatform({
    delayMs: 0,
    me: () => who,
    stepUp: createStepUp(),
  });
  __setPlatformClientForTests(api);
  qc = new QueryClient();
});
afterEach(() => {
  __resetPlatformClientForTests();
  vi.restoreAllMocks();
});

async function show(id = "h_hilltop", user = ADA) {
  const h = await api.getHospital(id);
  renderWithAuth(<NotesInputSection hospital={h} />, {
    user,
    queryClient: qc,
  });
  return screen.findByRole("region", { name: "Paste your clinical notes" });
}

describe("a hospital's paste your clinical notes", () => {
  it("is off by default and turns on only with the person's code, which no cache keeps", async () => {
    const put = vi.spyOn(api, "setNotesInput");
    const r = await show();
    expect(await within(r).findByText("Off")).toBeInTheDocument();
    await userEvent.click(within(r).getByRole("button", { name: "Turn on" }));
    const d = await screen.findByRole("dialog", {
      name: "Turn on pasting clinical notes?",
    });
    expect(put).not.toHaveBeenCalled();
    await userEvent.click(within(d).getByLabelText("Digit 1 of 6"));
    await userEvent.keyboard(MOCK_CODE);
    await userEvent.click(within(d).getByRole("button", { name: "Turn on" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        "h_hilltop",
        { enabled: true, mfa_code: MOCK_CODE },
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(await within(r).findByText("On")).toBeInTheDocument();
    expect(
      qc
        .getMutationCache()
        .getAll()
        .filter((m) =>
          JSON.stringify(m.state.variables ?? {}).includes(MOCK_CODE),
        ),
    ).toEqual([]);
  });

  it("turns off at once, with no code", async () => {
    const put = vi.spyOn(api, "setNotesInput");
    const r = await show("h_northgate");
    expect(await within(r).findByText("On")).toBeInTheDocument();
    await userEvent.click(within(r).getByRole("button", { name: "Turn off" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        "h_northgate",
        { enabled: false },
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await within(r).findByText("Off")).toBeInTheDocument();
  });

  it("an auditor sees it with no button", async () => {
    who = AMARA.email;
    const r = await show("h_northgate", AMARA);
    expect(await within(r).findByText("On")).toBeInTheDocument();
    expect(within(r).queryByRole("button")).toBeNull();
  });
});

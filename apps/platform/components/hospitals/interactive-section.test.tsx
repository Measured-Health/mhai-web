import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@mhai/api-client/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetPlatformClientForTests,
  __setPlatformClientForTests,
} from "@/lib/api/client";
import type { PlatformClient } from "@/lib/api/contract";
import { createMockPlatform } from "@/lib/api/mock";
import { createStepUp, MOCK_CODE } from "@/lib/api/step-up";
import { ADA, AMARA, renderWithAuth } from "@/tests/render";
import {
  CLOUD_CAPPED,
  CODE_NEEDED,
  CONFLICT,
  InteractiveSection,
  NO_CODE,
  ROUTE_UNSUPPORTED,
} from "./interactive-section";

vi.mock("next/navigation", () => ({
  usePathname: () => "/hospitals/h_northgate",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

let api: PlatformClient;
let who: string;
beforeEach(() => {
  who = ADA.email;
  api = createMockPlatform({
    delayMs: 0,
    me: () => who,
    stepUp: createStepUp(),
  });
  __setPlatformClientForTests(api);
});
afterEach(() => {
  __resetPlatformClientForTests();
  vi.restoreAllMocks();
});

async function show(id = "h_northgate", user = ADA) {
  const h = await api.getHospital(id);
  renderWithAuth(<InteractiveSection hospital={h} />, { user });
  return screen.findByRole("region", { name: "Follow-up questions" });
}
const change = async (r: HTMLElement) =>
  userEvent.click(await within(r).findByRole("button", { name: "Change" }));
const save = (r: HTMLElement) =>
  userEvent.click(within(r).getByRole("button", { name: "Save" }));
async function typeCode(d: HTMLElement, code = MOCK_CODE) {
  await userEvent.click(within(d).getByLabelText("Digit 1 of 6"));
  await userEvent.keyboard(code);
}

describe("a hospital's follow-up questions", () => {
  it("shows the position, each limit with its ceiling and what's in force", async () => {
    const r = await show();
    expect(
      (await within(r).findAllByRole("cell", { name: "No ceiling" })).length,
    ).toBe(3);
    const row = within(r).getByRole("row", {
      name: /Follow-up questions per consultation/,
    });
    expect(row).toHaveTextContent("3");
    expect(
      within(r).getAllByText("Follow-ups, and MHAI asks for missing details")
        .length,
    ).toBeGreaterThan(0);
  });

  it("says why a cloud hospital is limited", async () => {
    const r = await show("h_pilot");
    expect(await within(r).findByText(CLOUD_CAPPED)).toBeInTheDocument();
  });

  it("an auditor sees it with no Change", async () => {
    who = "amara.eze@measured-health.example";
    const r = await show("h_northgate", AMARA);
    await within(r).findByRole("table");
    expect(within(r).queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("lowering saves at once with no code, and says so first", async () => {
    const put = vi.spyOn(api, "setInteractive");
    const r = await show();
    await change(r);
    await userEvent.selectOptions(within(r).getByLabelText("Position"), "off");
    expect(within(r).getByText(NO_CODE)).toBeInTheDocument();
    await save(r);
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        "h_northgate",
        { position: "off" },
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      (await screen.findAllByText("Follow-up questions saved")).length,
    ).toBeGreaterThan(0);
  });

  it("raising asks for the code, and sends only what changed", async () => {
    const put = vi.spyOn(api, "setInteractive");
    const r = await show();
    await change(r);
    await userEvent.selectOptions(
      within(r).getByLabelText("Ceiling: follow-up questions per consultation"),
      "none",
    );
    await userEvent.selectOptions(
      within(r).getByLabelText("Hours a consultation stays open"),
      "4",
    );
    expect(within(r).getByText(CODE_NEEDED)).toBeInTheDocument();
    await save(r);
    const d = await screen.findByRole("dialog", {
      name: "Raise follow-up questions?",
    });
    expect(put).not.toHaveBeenCalled();
    await typeCode(d);
    await userEvent.click(within(d).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(
        "h_northgate",
        {
          limits: { open_hours: 4 },
          settings_version: 4,
          ceilings: { follow_ups: null },
          mfa_code: MOCK_CODE,
        },
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(
      (await screen.findAllByText("Follow-up questions saved")).length,
    ).toBeGreaterThan(0);
  });

  it("can't choose a position above trial on a cloud route; core's refusal says why", async () => {
    const r = await show("h_pilot");
    await change(r);
    const pos = within(r).getByLabelText("Position") as HTMLSelectElement;
    const clarify = within(pos).getByRole("option", {
      name: /MHAI asks for missing details; no follow-ups \(not with a cloud provider\)/,
    }) as HTMLOptionElement;
    expect(clarify.disabled).toBe(true);
    vi.spyOn(api, "setInteractive").mockRejectedValueOnce(
      new ApiError(409, "route_unsupported"),
    );
    await userEvent.selectOptions(pos, "shadow");
    await save(r);
    expect(await within(r).findByText(ROUTE_UNSUPPORTED)).toBeInTheDocument();
  });

  it("a stale version says someone changed it", async () => {
    const r = await show();
    await change(r);
    vi.spyOn(api, "setInteractive").mockRejectedValueOnce(
      new ApiError(409, "conflict"),
    );
    await userEvent.selectOptions(
      within(r).getByLabelText("Questions per clinician per hour"),
      "10",
    );
    await save(r);
    expect(await within(r).findByText(CONFLICT)).toBeInTheDocument();
  });

  it("asks for the code when core says the change needs one", async () => {
    const r = await show();
    await change(r);
    vi.spyOn(api, "setInteractive").mockRejectedValueOnce(
      new ApiError(403, "mfa_required"),
    );
    await userEvent.selectOptions(within(r).getByLabelText("Position"), "off");
    await save(r);
    expect(
      await screen.findByRole("dialog", { name: "Raise follow-up questions?" }),
    ).toBeInTheDocument();
  });

  it("is calm, not a failure, on a core without the route", async () => {
    vi.spyOn(api, "getInteractive").mockRejectedValue(
      new ApiError(404, "not_found"),
    );
    const r = await show();
    expect(await within(r).findByText("Not available yet")).toBeInTheDocument();
  });
});

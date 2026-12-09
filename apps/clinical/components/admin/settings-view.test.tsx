import { screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminClient } from "@/lib/api/admin";
import { ApiError } from "@/lib/api/errors";
import { DEMO_EMAILS, MOCK_CODE } from "@/lib/auth/mock";
import { screenAdminAs } from "@/tests/admin";
import { enterCode, renderAdmin } from "@/tests/admin-render";

const holder = vi.hoisted(() => ({ client: null as unknown as AdminClient }));
vi.mock("@/lib/api/admin", () => ({ getAdminClient: () => holder.client }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/settings",
}));
import { SettingsView, settingsPatch } from "./settings-view";

beforeEach(() => {
  holder.client = screenAdminAs(DEMO_EMAILS.director);
});
afterEach(() => vi.restoreAllMocks());

const ready = () =>
  screen.findByRole("switch", {
    name: "Require two-step verification for clinicians",
  });

describe("SettingsView", () => {
  it("shows the hospital's rules, with sign-in and reviewing by specialty read-only", async () => {
    renderAdmin(<SettingsView />);
    expect(await ready()).toBeChecked();
    expect(screen.getByLabelText("Flag as overdue after")).toHaveValue("4");
    expect(
      screen.getByText(/Hospital admins always need it/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Sign out after inactivity")).toHaveValue(
      "30",
    );
    expect(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    ).toBeChecked();
    // Core has no reviewing by specialty: said, never offered.
    expect(
      screen.queryByRole("switch", {
        name: "Reviewers must share the specialty",
      }),
    ).toBeNull();
    const review = screen.getByRole("region", { name: "Corrections review" });
    expect(within(review).getByText("Not available yet")).toBeInTheDocument();
    const signIn = screen.getByRole("region", { name: "Sign-in" });
    expect(within(signIn).getByText("Not set up")).toBeInTheDocument();
    expect(within(signIn).queryByText("Allowed email domains")).toBeNull();
    expect(within(signIn).queryByRole("textbox")).toBeNull();
    expect(within(signIn).queryByRole("switch")).toBeNull();
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
  });

  it("saves a tightening edit at once, with no code", async () => {
    const update = vi.spyOn(holder.client, "updateSettings");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    );
    await userEvent.selectOptions(
      screen.getByLabelText("Sign out after inactivity"),
      "5",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        { version: 1, allow_trust_device: false, idle_timeout_minutes: 5 },
        null,
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save changes" }),
      ).toBeDisabled(),
    );
    expect(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    ).not.toBeChecked();
  });

  it("keeps your changes when someone else saved first (Review Focus 2)", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(
      screen.getByLabelText("Sign out after inactivity"),
      "5",
    );
    // Another admin saves a different setting first.
    await holder.client.updateSettings(
      { version: 1, review_overdue_hours: 8 },
      null,
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("Someone else saved the settings just now"),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Flag as overdue after")).toHaveValue("8"),
    );
    expect(screen.getByLabelText("Sign out after inactivity")).toHaveValue("5");
    const update = vi.spyOn(holder.client, "updateSettings");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        { version: 2, idle_timeout_minutes: 5 },
        null,
        expect.anything(),
      ),
    );
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
  });

  it("asks for your code before an edit that loosens sign-in", async () => {
    const update = vi.spyOn(holder.client, "updateSettings");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      screen.getByRole("switch", {
        name: "Require two-step verification for clinicians",
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save settings that loosen sign-in?",
    });
    expect(update).not.toHaveBeenCalled();
    await enterCode(dialog, "000000");
    expect(
      await within(dialog).findByText("That code didn't work. Try again."),
    ).toBeInTheDocument();
    await enterCode(dialog, MOCK_CODE);
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    expect(update).toHaveBeenLastCalledWith(
      { version: 1, require_mfa_for_clinicians: false },
      { mfaCode: MOCK_CODE },
      { idempotencyKey: expect.any(String) },
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a longer idle timeout needs the code; Cancel sends nothing", async () => {
    const update = vi.spyOn(holder.client, "updateSettings");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(
      screen.getByLabelText("Sign out after inactivity"),
      "120",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save settings that loosen sign-in?",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Sign out after inactivity")).toHaveValue(
      "120",
    );
  });

  it("undoes unsaved changes", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    ).toBeChecked();
  });

  it("asks before leaving with unsaved changes", async () => {
    renderAdmin(
      <>
        <SettingsView />
        <a href="/admin/staff">Go to staff</a>
      </>,
    );
    await ready();
    await userEvent.click(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    );
    await userEvent.click(screen.getByRole("link", { name: "Go to staff" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Leave without saving?",
    });
    expect(
      within(dialog).getByText(
        "Your changes to the hospital settings will be lost.",
      ),
    ).toBeInTheDocument();
  });

  it("can't save offline, and says so", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    );
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    expect(
      screen.getByText("You're offline. Saving needs a connection."),
    ).toBeInTheDocument();
  });

  it("links the offline reason to the disabled Save", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderAdmin(<SettingsView />);
    await ready();
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toHaveAccessibleDescription("You're offline. Saving needs a connection.");
  });

  it("offers Try again when the settings can't load", async () => {
    vi.spyOn(holder.client, "getSettings").mockRejectedValueOnce(
      new ApiError(403, "forbidden"),
    );
    renderAdmin(<SettingsView />);
    expect(await screen.findByText("You can't do this")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await ready();
  });

  it("says so, not a skeleton, when first opened offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    onlineManager.setOnline(false);
    try {
      renderAdmin(<SettingsView />);
      expect(
        await screen.findByText(
          "You're offline. Settings will load when you reconnect.",
        ),
      ).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("keeps the form when a refresh fails, with the banner above it", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    );
    vi.spyOn(holder.client, "updateSettings").mockRejectedValue(
      new ApiError(409, "conflict"),
    );
    vi.spyOn(holder.client, "getSettings").mockRejectedValue(
      new ApiError(403, "forbidden"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    expect(await ready()).toBeChecked();
    expect(
      screen.getByRole("switch", { name: 'Allow "trust this device"' }),
    ).not.toBeChecked();
  });

  it("never writes two-step as 2-step", async () => {
    const { container } = renderAdmin(<SettingsView />);
    await ready();
    expect(container.textContent).not.toMatch(/2-step/i);
    expect(
      screen.getByText(/Skips two-step for 30 days on a personal device/),
    ).toBeInTheDocument();
  });

  it("only says Connected to a domain when sign-on is connected", async () => {
    const real = await holder.client.getSettings();
    vi.spyOn(holder.client, "getSettings").mockResolvedValue({
      ...real,
      sso: { status: "error", domain: "pilot-hospital.example" },
    });
    renderAdmin(<SettingsView />);
    await ready();
    const signIn = screen.getByRole("region", { name: "Sign-in" });
    expect(within(signIn).getByText("Needs attention")).toBeInTheDocument();
    expect(within(signIn).queryByText(/Connected to/)).toBeNull();
    expect(
      within(signIn).getByText(/Domain: pilot-hospital\.example/),
    ).toBeInTheDocument();
  });
});

describe("SettingsView: follow-up questions (core 1.51.0)", () => {
  const region = () =>
    screen.getByRole("region", { name: "Follow-up questions" });
  const followUps = () =>
    screen.getByLabelText(
      "Follow-up questions per consultation",
    ) as HTMLSelectElement;

  it("shows it on, the five limits, and options above the ceiling disabled and explained", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    const r = region();
    expect(within(r).getByText("On")).toBeInTheDocument();
    expect(followUps()).toHaveValue("5");
    const ten = within(followUps()).getByRole("option", {
      name: "10 (above Measured Health's limit)",
    }) as HTMLOptionElement;
    expect(ten.disabled).toBe(true);
    expect(
      (
        within(followUps()).getByRole("option", {
          name: "3",
        }) as HTMLOptionElement
      ).disabled,
    ).toBe(false);
    expect(followUps()).toHaveAccessibleDescription(
      /Measured Health's limit: 5\./,
    );
    for (const name of [
      "Times MHAI can ask for missing details",
      "Details asked for at a time",
      "A consultation stays open for",
      "Questions per clinician per hour",
    ])
      expect(screen.getByLabelText(name)).toBeInTheDocument();
    expect(screen.getByLabelText("A consultation stays open for")).toHaveValue(
      "12",
    );
  });

  it("isn't shown for a core before 1.51.0", async () => {
    const real = await holder.client.getSettings();
    const { interactive: _ic, ...older } = real;
    void _ic;
    vi.spyOn(holder.client, "getSettings").mockResolvedValue(older);
    renderAdmin(<SettingsView />);
    await ready();
    expect(
      screen.queryByRole("region", { name: "Follow-up questions" }),
    ).toBeNull();
  });

  it("an unreadable part: status unavailable, the rest of Settings, and Switch off", async () => {
    const real = await holder.client.getSettings();
    const off = vi.spyOn(holder.client, "switchOffInteractive");
    vi.spyOn(holder.client, "getSettings").mockResolvedValue({
      ...real,
      limits: {
        review_overdue_hours: real.limits.review_overdue_hours,
        idle_timeout_minutes: real.limits.idle_timeout_minutes,
      },
      interactive: null,
    });
    renderAdmin(<SettingsView />);
    // The rest of Settings is all there.
    expect(await ready()).toBeChecked();
    expect(screen.getByLabelText("Sign out after inactivity")).toHaveValue(
      "30",
    );
    const r = region();
    expect(
      within(r).getByText("Follow-up questions: status unavailable"),
    ).toBeInTheDocument();
    // Nothing of the part is shown in part.
    expect(
      screen.queryByLabelText("Follow-up questions per consultation"),
    ).toBeNull();
    expect(within(r).queryByText("On")).toBeNull();
    await userEvent.click(
      within(r).getByRole("button", { name: "Switch off" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off follow-up questions?",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Switch off" }),
    );
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
  });

  it("saves a lower limit at once, with no code", async () => {
    const update = vi.spyOn(holder.client, "updateSettings");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(followUps(), "3");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        { version: 1, interactive_follow_ups: 3 },
        null,
        { idempotencyKey: expect.any(String) },
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByText("They apply from the next question."),
    ).toBeInTheDocument();
  });

  it("asks for the code before raising a limit", async () => {
    const update = vi.spyOn(holder.client, "updateSettings");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(
      screen.getByLabelText("Questions per clinician per hour"),
      "60",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Save higher limits?",
    });
    expect(update).not.toHaveBeenCalled();
    await enterCode(dialog, MOCK_CODE);
    expect(await screen.findByText("Settings saved")).toBeInTheDocument();
    expect(update).toHaveBeenLastCalledWith(
      { version: 1, interactive_turns_per_hour: 60 },
      { mfaCode: MOCK_CODE },
      { idempotencyKey: expect.any(String) },
    );
  });

  it("asks for the code when core says the save needs one", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(followUps(), "3");
    vi.spyOn(holder.client, "updateSettings").mockRejectedValueOnce(
      new ApiError(403, "mfa_required"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByRole("dialog", { name: "Save higher limits?" }),
    ).toBeInTheDocument();
  });

  it("says a limit is above Measured Health's when core refuses it", async () => {
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.selectOptions(followUps(), "3");
    vi.spyOn(holder.client, "updateSettings").mockRejectedValueOnce(
      new ApiError(422, "validation_failed"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(
      await screen.findByText("A limit is above what Measured Health allows"),
    ).toBeInTheDocument();
  });

  it("switches off at once after a confirm, with no code", async () => {
    const off = vi.spyOn(holder.client, "switchOffInteractive");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      within(region()).getByRole("button", { name: "Switch off" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off follow-up questions?",
    });
    expect(within(dialog).queryByLabelText("Digit 1 of 6")).toBeNull();
    expect(off).not.toHaveBeenCalled();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Switch off" }),
    );
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText("Follow-up questions switched off"),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const r = region();
    expect(within(r).getByText("Off")).toBeInTheDocument();
    expect(
      within(r).getByText(/Only Measured Health can switch it back on/),
    ).toBeInTheDocument();
    // Only Measured Health switches it back on: no button here.
    expect(within(r).queryByRole("button", { name: "Switch off" })).toBeNull();
  });

  it("Keep on sends nothing", async () => {
    const off = vi.spyOn(holder.client, "switchOffInteractive");
    renderAdmin(<SettingsView />);
    await ready();
    await userEvent.click(
      within(region()).getByRole("button", { name: "Switch off" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Switch off follow-up questions?",
    });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Keep on" }),
    );
    expect(off).not.toHaveBeenCalled();
  });

  it("says why it's limited when a cloud route caps it", async () => {
    const real = await holder.client.getSettings();
    vi.spyOn(holder.client, "getSettings").mockResolvedValue({
      ...real,
      interactive: {
        ...real.interactive!,
        cloud_route: true,
        effective_position: "shadow",
      },
    });
    renderAdmin(<SettingsView />);
    await ready();
    const r = region();
    expect(within(r).getByText("Limited")).toBeInTheDocument();
    expect(within(r).getByText(/cloud AI service/)).toBeInTheDocument();
  });
});

describe("settingsPatch", () => {
  it("sends only real changes", async () => {
    const s = await screenAdminAs(null).getSettings();
    expect(settingsPatch(s, {})).toBeNull();
    expect(settingsPatch(s, { allow_trust_device: true })).toBeNull();
    expect(settingsPatch(s, { allow_trust_device: false })).toEqual({
      version: 1,
      allow_trust_device: false,
    });
    // An interactive limit only when it differs from the saved choice.
    expect(settingsPatch(s, { interactive_follow_ups: 5 })).toBeNull();
    expect(settingsPatch(s, { interactive_follow_ups: 3 })).toEqual({
      version: 1,
      interactive_follow_ups: 3,
    });
  });
});

describe("Settings: paste your clinical notes (core 1.54.0)", () => {
  const region = () =>
    screen.getByRole("region", { name: "Paste your clinical notes" });

  it("shows it on, and turns it off at once after a confirm, with no code", async () => {
    const off = vi.spyOn(holder.client, "switchOffNotesInput");
    renderAdmin(<SettingsView />);
    await ready();
    expect(within(region()).getByText("On")).toBeInTheDocument();
    await userEvent.click(
      within(region()).getByRole("button", { name: "Turn off" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Turn off pasting clinical notes?",
    });
    expect(within(dialog).queryByLabelText("Digit 1 of 6")).toBeNull();
    expect(off).not.toHaveBeenCalled();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Turn off" }),
    );
    await waitFor(() => expect(off).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(region()).getByText("Off")).toBeInTheDocument();
    // Only Measured Health turns it back on: no button here.
    expect(
      within(region()).queryByRole("button", { name: "Turn off" }),
    ).toBeNull();
  });

  it("an older core: no section; an unreadable part: still Turn off", async () => {
    const real = await holder.client.getSettings();
    const { notes_input: _n, ...older } = real;
    void _n;
    const get = vi.spyOn(holder.client, "getSettings").mockResolvedValue(older);
    const { unmount } = renderAdmin(<SettingsView />);
    await ready();
    expect(
      screen.queryByRole("region", { name: "Paste your clinical notes" }),
    ).toBeNull();
    unmount();
    get.mockResolvedValue({ ...real, notes_input: null });
    renderAdmin(<SettingsView />);
    await ready();
    expect(within(region()).getByText("Unavailable")).toBeInTheDocument();
    expect(
      within(region()).getByRole("button", { name: "Turn off" }),
    ).toBeInTheDocument();
  });
});

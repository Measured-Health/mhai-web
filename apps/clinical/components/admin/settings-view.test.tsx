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
      "15",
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

describe("settingsPatch", () => {
  it("sends only real changes", async () => {
    const s = await screenAdminAs(null).getSettings();
    expect(settingsPatch(s, {})).toBeNull();
    expect(settingsPatch(s, { allow_trust_device: true })).toBeNull();
    expect(settingsPatch(s, { allow_trust_device: false })).toEqual({
      version: 1,
      allow_trust_device: false,
    });
  });
});

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitedError } from "@mhai/api-client/errors";
import { ApiError } from "@/lib/api/errors";
import { MOCK_NOTES_EXAMPLE, readMockNotes } from "@/lib/api/mock-notes";

const extract = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/notes", () => ({
  getNotesClient: () => ({ extract }),
}));
import { ConsultationForm } from "./consultation-form";
import { COULDNT_READ, FILL_LABEL, NOTES_TITLE } from "./notes-panel";

// "Paste your clinical notes" (core 1.54.0) on the consultation form.
// Synthetic notes only.
const REPLY = readMockNotes(MOCK_NOTES_EXAMPLE);

beforeEach(() => {
  extract.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

const setup = (props: Partial<Parameters<typeof ConsultationForm>[0]> = {}) => {
  const user = userEvent.setup({ delay: null });
  const onSubmit = vi.fn();
  const onNotesOff = vi.fn();
  render(
    <ConsultationForm
      onSubmit={onSubmit}
      notesInput
      onNotesOff={onNotesOff}
      {...props}
    />,
  );
  return { user, onSubmit, onNotesOff };
};

const paste = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: NOTES_TITLE }));
  const box = screen.getByLabelText("Your notes");
  await user.click(box);
  await user.paste(MOCK_NOTES_EXAMPLE);
  await user.click(screen.getByRole("button", { name: FILL_LABEL }));
};

describe("paste your clinical notes", () => {
  it("isn't there unless sign-in turned it on", () => {
    render(<ConsultationForm onSubmit={vi.fn()} />);
    expect(screen.queryByText(NOTES_TITLE)).toBeNull();
  });

  it("is collapsed until opened, then fills the empty fields from the notes", async () => {
    extract.mockResolvedValue(REPLY);
    const { user } = setup();
    expect(
      screen.getByLabelText("Your notes", { selector: "textarea" }),
    ).not.toBeVisible();
    await paste(user);
    expect(extract).toHaveBeenCalledWith(MOCK_NOTES_EXAMPLE);
    expect(screen.getByLabelText(/^Age/)).toHaveValue("33");
    expect(screen.getByRole("radio", { name: "Female" })).toBeChecked();
    const question = (
      screen.getByLabelText(/^Clinical question/) as HTMLTextAreaElement
    ).value;
    expect(question).toMatch(/^\?appendicitis vs ectopic\n/);
    // Nothing dropped: what no field took is in the question.
    expect(question).toMatch(/Other notes: PT \? not done; Seen by RVS team/);
    expect(screen.getAllByText("From your notes").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Couldn't read these abbreviations: RVS/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/PT: pregnancy test or prothrombin time\?/),
    ).toBeInTheDocument();
    // The notes as read stay on screen, and the review takes the focus.
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Your notes as MHAI read them" }),
      ).toHaveFocus(),
    );
  });

  it("never sends until the clinician ticks that they checked it", async () => {
    extract.mockResolvedValue(REPLY);
    const { user, onSubmit } = setup();
    await paste(user);
    await user.click(screen.getByRole("radio", { name: /Urgent/ }));
    await user.click(screen.getByRole("button", { name: /Analyse/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    const tick = screen.getByRole("checkbox", {
      name: "I've checked these details against my notes",
    });
    expect(tick).toHaveFocus();
    expect(
      screen.getByText(/Tick this once you've checked the form/),
    ).toBeInTheDocument();
    await user.click(tick);
    await user.click(screen.getByRole("button", { name: /Analyse/ }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      patient_data: { age: 33, sex: "female" },
      urgency: "urgent",
    });
  });

  it("filling again clears the tick", async () => {
    extract.mockResolvedValue(REPLY);
    const { user } = setup();
    await paste(user);
    await user.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("checkbox")).toBeChecked();
    await user.click(screen.getByRole("button", { name: /Edit notes/ }));
    await user.click(screen.getByRole("button", { name: FILL_LABEL }));
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("never overwrites a field the clinician typed, and says the notes differ", async () => {
    extract.mockResolvedValue(REPLY);
    const { user } = setup();
    await user.type(screen.getByLabelText(/^Age/), "43");
    await paste(user);
    expect(screen.getByLabelText(/^Age/)).toHaveValue("43");
    expect(
      screen.getByText(
        "Your notes say 33 years; the form says 43 years. The form keeps 43 years.",
      ),
    ).toBeInTheDocument();
  });

  it("a field edited after filling loses its mark", async () => {
    extract.mockResolvedValue(REPLY);
    const { user } = setup();
    await paste(user);
    const age = document.getElementById("f-age")!;
    expect(within(age).getByText("From your notes")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Age/), "4");
    expect(within(age).queryByText("From your notes")).toBeNull();
  });

  it("keeps nothing in browser storage or the title", async () => {
    extract.mockResolvedValue(REPLY);
    const { user } = setup();
    await paste(user);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.title).not.toMatch(/c\/o|appendicitis/);
  });

  it("when core has it off (404), the box goes", async () => {
    extract.mockRejectedValue(new ApiError(404, "not_found"));
    const { user, onNotesOff } = setup();
    await paste(user);
    expect(onNotesOff).toHaveBeenCalledTimes(1);
  });

  it("when the notes can't be read, they stay and the form can be filled by hand", async () => {
    extract.mockRejectedValue(new ApiError(503, "unavailable"));
    const { user } = setup();
    await paste(user);
    expect(screen.getByRole("alert")).toHaveTextContent(COULDNT_READ);
    expect(screen.getByLabelText("Your notes")).toHaveValue(MOCK_NOTES_EXAMPLE);
    expect(screen.getByLabelText(/^Age/)).toHaveValue("");
  });

  it("after 429, waits as long as core said", async () => {
    extract.mockRejectedValue(new RateLimitedError(30));
    const { user } = setup();
    await paste(user);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Try again in 30 seconds/,
    );
    expect(screen.getByRole("button", { name: FILL_LABEL })).toBeDisabled();
  });

  it("over 6,000 characters the button is off and the count says so", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: NOTES_TITLE }));
    await user.click(screen.getByLabelText("Your notes"));
    await user.paste("a".repeat(6001));
    expect(screen.getByText("6,001 / 6,000")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: FILL_LABEL })).toBeDisabled();
    expect(extract).not.toHaveBeenCalled();
  });

  it("drops a reply that lands after the form is gone", async () => {
    let resolve!: (v: unknown) => void;
    extract.mockReturnValue(new Promise((r) => (resolve = r)));
    const user = userEvent.setup({ delay: null });
    const { unmount } = render(
      <ConsultationForm onSubmit={vi.fn()} notesInput onNotesOff={vi.fn()} />,
    );
    await paste(user);
    unmount();
    await act(async () => resolve(REPLY));
  });
});

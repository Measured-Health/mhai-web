import { expect, test } from "./csp";
import {
  expectNoForbiddenWords,
  expectNoStorage,
  fillForm,
  signIn,
} from "./helpers";

// Interactive consultations (design §4) on the mock client: a request for
// details, the answer with them, then a follow-up that escalates.
test.afterEach(async ({ page }) => {
  await expectNoStorage(page);
  await expectNoForbiddenWords(page);
});

test("details asked, answered, then a follow-up in the same consultation", async ({
  page,
}) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/$/);
  await fillForm(page, "Synthetic case: amoxicillin dose for this child?");
  await page.getByRole("button", { name: /Analyse/ }).click();

  // The request for details: our own wording, no confidence level.
  await expect(
    page.getByRole("heading", {
      name: "MHAI needs more details to answer safely",
    }),
  ).toBeVisible();
  await expect(page.getByText(/confidence/i)).toHaveCount(0);
  const weight = page.getByRole("group", { name: "Weight (kg)" });
  await weight.getByRole("spinbutton").fill("12");
  const signs = page.getByRole("group", { name: "General danger signs" });
  await signs.getByLabel("None of these").check();
  await page.getByRole("button", { name: "Submit details" }).click();

  // The details as the clinician gave them, then a normal answer.
  const details = page.getByRole("region", { name: "Details added" });
  await expect(
    details.getByText(
      "Details added: Weight (kg): 12 kg; General danger signs: None of these",
    ),
  ).toBeVisible();
  await expect(
    details.getByRole("heading", { name: "Unstable angina" }),
  ).toBeVisible({ timeout: 30_000 });

  // A follow-up: what is left, then an escalated turn labelled as such.
  await expect(page.getByText(/5 follow-ups left · open until/)).toBeVisible();
  await page
    .getByLabel("Ask a follow-up")
    .fill("Is that safe with low potassium?");
  await page.getByRole("button", { name: /^Send$/ }).click();
  const follow = page.getByRole("region", { name: "Follow-up" });
  // The escalated draft starts closed; opened, it is labelled as such.
  await follow
    .getByRole("button", { name: "Show the unverified draft" })
    .click({ timeout: 30_000 });
  await expect(
    follow.getByText("Possible assessment · not verified"),
  ).toBeVisible();
  await expect(follow.getByText("Asked after: answer 1")).toBeVisible();
  await expect(follow.getByRole("status", { name: /confidence/i })).toHaveCount(
    0,
  );
  await expect(page.getByText(/4 follow-ups left · open until/)).toBeVisible();
});

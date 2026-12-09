import { expect, test, type Page } from "./csp";
import { expectNoStorage, isMobile, signIn } from "./helpers";

// "Paste your clinical notes" (core 1.54.0) in the demo: MHAI fills the
// empty fields of the form from a clinician's notes, and nothing is sent
// until the clinician ticks that they checked it. The notes stay in memory:
// never an address, the title, the console or storage. Synthetic notes only.

test.use({ trace: "off", screenshot: "off", video: "off" });
// Turns off error-context.md (an ARIA snapshot of the page) on failure.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";

const NOTES = [
  "41M, c/o cough x5/7, SOB. T 38.2, BP 128/84, PR 96.",
  "RDT neg. No haemoptysis.",
  "?pneumonia, what next",
].join("\n");
const SECRETS = ["haemoptysis", "c/o cough", "pneumonia"];

type Seen = { urls: string[]; console: string[] };
const seen = new WeakMap<Page, Seen>();

test.beforeEach(({ page }) => {
  const s: Seen = { urls: [], console: [] };
  seen.set(page, s);
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) s.urls.push(f.url());
  });
  page.on("request", (r) => s.urls.push(r.url()));
  page.on("console", (m) => s.console.push(m.text()));
  page.on("pageerror", (e) => s.console.push(e.message));
});

test.afterEach(async ({ page }) => {
  if (page.url() === "about:blank") return;
  const s = seen.get(page)!;
  try {
    await expectNoStorage(page);
    const title = await page.title();
    for (const text of [...s.urls, page.url(), title, ...s.console]) {
      let plain = text;
      try {
        plain = decodeURIComponent(text);
      } catch {
        // keep the raw text
      }
      for (const secret of SECRETS)
        expect(
          plain.includes(secret),
          "the notes reached an address, the title or the console",
        ).toBe(false);
    }
  } finally {
    await page.goto("about:blank").catch(() => {});
  }
});

test("fills the form from pasted notes, and asks for the check before sending", async ({
  page,
}) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/$/);
  await page.getByRole("button", { name: /Start a consultation/ }).click();
  await page.getByRole("button", { name: "Paste your clinical notes" }).click();
  const box = page.getByRole("textbox", { name: "Your notes" });
  await expect(box).toHaveAttribute("spellcheck", "false");
  await box.fill(NOTES);
  await page
    .getByRole("button", { name: "Fill the form from my notes" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your notes as MHAI read them" }),
  ).toBeFocused();
  await expect(page.getByRole("textbox", { name: /^Age/ })).toHaveValue("41");
  await expect(
    page.getByRole("radio", { name: "Male", exact: true }),
  ).toBeChecked();
  await page.getByRole("radio", { name: /Urgent/ }).click();
  if (isMobile(page)) {
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("button", { name: "Next" }).click();
  }
  await page.getByRole("button", { name: /Analyse/ }).click();
  const tick = page.getByRole("checkbox", {
    name: "I've checked these details against my notes",
  });
  await expect(tick).toBeFocused();
  await expect(page).toHaveURL(/\/$/);
  await tick.check();
  await page.getByRole("button", { name: /Analyse/ }).click();
  await expect(page).toHaveURL(/\/c\//);
});

# Contributing to mhai-web

The clinician-facing frontend for MHAI (Next.js, TypeScript, Tailwind). The
backend and its API live in
[Measured-Health/mhai-multiagent](https://github.com/Measured-Health/mhai-multiagent).
Shared rules (commit conventions, clinical change control, releases) follow
that repo's CONTRIBUTING.md; this file covers what's specific to the
frontend.

1. Use the Node version in `.nvmrc` (`nvm use`), then `npm ci`
2. Branch off `main` (`feat/<topic>`, `fix/<issue>-<topic>`, `chore/<topic>`;
   agents use `agent/<topic>`)
3. Before pushing: `npm run lint`, `npm run typecheck`,
   `npm run format:check`, `npm run build`
4. Open a PR and fill in the template

## What CI enforces

Every PR must pass:

- `npm ci` with the committed lockfile;
- ESLint;
- Prettier;
- `tsc --noEmit`;
- tests (once added);
- a production build;
- the bundle check (`npm run check:bundle`);
- the script tests (`node --test`);
- a gitleaks scan of history.

## Security by design

We build securely, and security is part of the design, not a review step at
the end:

- **Every design spec in `docs/specs/` has a Security and threat model
  section** (assets, trust boundaries, threats, decided controls,
  abuse-case tests, residual risk and sign-off). A spec without it isn't
  approved, and the plan carries its abuse-case tests into its tasks.
- **Code follows the rules below and the `secure-build` skill** in
  `.claude/skills/`: patient data in the browser, the BFF and its exact
  proxy shapes, fail-closed readers, auth UI and auditor separation.
- **Every PR gets a security review** (the `security-review` skill) before
  it's opened, and a bug fix starts with a failing test (`bug-hunt`).

## Conventions

- **Commits:** imperative subject of at most 72 characters ("Add the
  confidence badge"); the body explains _why_. One logical change per
  commit. No AI attribution.
- **Dependencies:** `npm install -E <pkg> -w @mhai/clinical` to pin exact
  versions in the app; the root holds shared tooling only. Commit
  `package-lock.json`. Dependabot proposes upgrades weekly.
- **Node:** the version in `.nvmrc`; `engines` in `package.json` matches.

## Clinical UI rules

- **Design v3 is the visual source of truth:** the boards in `design/v3/`
  and the spec `docs/specs/2026-10-13-ui-design-v3.md`. The v2 mockup
  (`design/mhai-clinical-mockup-v2.html`) is the checklist of what the
  app must contain.
- **Show only what the API returns.** Never invent a confidence bar, a
  timing or an ICD-10 code; hide the element when the field is missing.
- **Clinicians never see technical terms:** no "trust score", "NLI",
  "semantic entropy", PASS/REGENERATE/ESCALATE or KB ids. Use the
  plain-language mapping from the Phase 1 build guide.
- **Escalated or degraded results** (`decision: escalate` or
  `degraded: true`) always show the review banner and never show a
  confidence level.
- Changes to how results, confidence or citations are shown get the
  `clinical-review` label and sign-off from someone clinical.

## Patient data in the browser

- **Never log patient data** to the console, analytics or error tracking.
- **Never store PHI** in `localStorage`, `sessionStorage`, IndexedDB or
  service-worker caches, **with one exception: the offline outbox**
  (`apps/clinical/lib/offline/`). It holds only questions, feedback and
  follow-up turns (a follow-up or the details MHAI asked for, at most one
  per consultation, only once its first question reached the server) that
  couldn't be sent yet:
  - encrypted with AES-GCM under a non-extractable device key;
  - bound to the signed-in user (hashed);
  - deleted once synced, when the user deletes it, and on a **manual**
    sign-out (any Sign out button, including Sign out everywhere);
  - purged on next use once older than 24 hours (owner decision, 10 Dec 2026: text is kept at most 24 hours);
  - kept after an idle or expired sign-out (still encrypted and bound to
    the user) until the same user's next sign-in, when it syncs. Other
    users never see it.

  Nothing else (results, history, drafts) is ever stored in the browser.
  The unsent consultation form is kept **server-side** instead (core's
  `/me/draft`, `lib/drafts/`): memory only here, never in storage, the URL
  or the title. The product
  owner gave clinical and privacy sign-off on 16 October 2026. Any change
  to the outbox needs `clinical-review` and a new sign-off. The hashed owner id
  (`sha256("mhai-outbox:" + username)`) is the one accepted exception to
  "nothing about the account in browser storage": it is never the plain
  username, and it only exists while an item waits.

- **Patient alerts show names and MRNs** (Plan 5a). They are held in memory
  only: the query cache, React state and the pop-ups, all cleared on
  sign-out. Never write them to storage, the URL, the document title, logs
  or analytics; don't add print, export or copy for them; and "Ask MHAI
  about it" must never copy the patient's name, MRN or location into a
  consultation. **Clinical and privacy sign-off is required before live
  use** for: names and MRNs in alerts, the bell and pop-ups; alerts kept in
  memory only; Critical alerts always popping up; and alerts present at
  sign-in (or created while the first check fails) not popping up but being
  counted on the bell. It hasn't been given yet, so alerts run on sample
  data only. Any change to how alerts handle patient identifiers needs
  `clinical-review` and that sign-off.
- **Patient matches show names and MRNs to hospital admins** (core's
  `/hospital/patient-matches`). Like alerts they are in memory only: the
  list is held with `gcTime: 0` and never refetched on focus or reconnect
  (core audits every read), and the MRN typed to exclude a patient stays in
  the form's state and is cleared once it's done. Never in storage, the
  URL, the title or logs; no print, export or copy.
- **Analysis shows hospital-wide counts and de-identified patient rows**
  (Plan 6). Clinical, privacy and legal sign-off is required before live
  use, and it hasn't been given, so Analysis runs on sample data only and
  stays off in live mode until `ANALYSIS_SIGNED_OFF=true` is set. Every
  count is read under the small-group rule ("Fewer than 5"); never put its
  filters, counts or patient rows in storage, the URL, the title or logs,
  and never export or print the patient list. Any change to what Analysis
  shows or who can open it needs `clinical-review` and that sign-off.
- **Platform Analysis shows counts and rates across hospitals** (Plan 12a).
  Clinical, privacy and legal sign-off is required before live use, and it
  hasn't been given, so it runs on sample data only and stays off in live
  mode until the backend switch is on and `ANALYSIS_SIGNED_OFF=true` is set.
  Every count is read under the small-group rule ("Fewer than 5") and a
  view that would give a hidden value away fails closed; never put its
  filters, scope or figures in storage, the URL, the title or logs. Any
  change to what it shows, to the guards in `@mhai/ui/guards`, or to who can
  open it or its access trail needs `clinical-review` and that sign-off.
- **Named access shows patient names, and only to someone covered by a
  verified clearance letter** (Plan 11). Clinical, privacy and legal
  sign-off is required before live use, and it hasn't been given, so it runs
  on sample data only and stays off in live mode until
  `NAMED_ACCESS_SIGNED_OFF=true` is set and the backend switch is raised.
  The letter rules: **no preview** (show only the file's name and size; pages
  are viewed one server-made image at a time, as a Blob in component state,
  with no download and no print); **no caching** (never in a query cache,
  browser storage, a service worker or the URL, and the page images are
  `no-store`); **no file names in logs** or analytics. Names end at their end
  date, on a revocation and on any `clearance_ended`, `not_cleared` or
  `named_access_off` refusal. Named patient rows in Analysis are **only in
  memory**: fetched by `POST analysis/patients/named` (the purpose and its
  note are in the body, **never in the URL**), held in a query with
  `gcTime: 0`, never logged, and dropped at `named_until`, when the 30-second
  clearance check changes, and on a filter change or sign-out. Any change to
  this needs `clinical-review` and that sign-off.
- **Alerts are EMR-agnostic** ([ADR 0003](docs/adr/0003-many-emr-systems.md)):
  no vendor or product names anywhere, the record link comes from the API
  (`emr_link`), and only the hospital's own `source_label` is shown.
  Credentials are write-only and never reach the browser after they are
  typed. `scripts/no-vendor-names.test.mjs` fails on any vendor name.

- **Use mock or synthetic data only** in code, tests, Storybook and
  screenshots.

## API contract

- **Types for backend calls are generated from the backend's committed
  `openapi.json`** (once mhai-multiagent #8 lands). Never write them by
  hand.
- **A backend breaking change needs a matching PR here** before it ships.
- **Never send a user or clinician id from the client.** The backend takes
  identity from the session.

## Releases

- Semantic versioning and git tags (`vX.Y.Z`).
- Keep [CHANGELOG.md](CHANGELOG.md) current under _Unreleased_.

## Architecture decisions

Record significant decisions in `docs/adr/` (template:
`docs/adr/0000-template.md`).

## Agent contributions

AI coding agents (Claude Code, Cursor and similar) may implement changes,
but a human decides what reaches `main`. Every agent change follows this
loop:

```
 agent implements ──▶ agent opens PR ──▶ human reviews
        ▲                                     │
        │                         ┌───────────┴───────────┐
        │                      passes                  doesn't pass
        │                         │                        │
        │                 human merges by hand    human requests changes
        │                                          (optional correction notes)
        └──────── agent reads the notes, fixes the same PR ┘
```

### The agent

- Works on its own branch (`agent/<short-topic>` or `fix/<issue>`), never
  on `main`.
- Before opening the PR: runs `npm run lint`, `npm run typecheck`,
  `npm run format:check` and `npm run build`, and adds tests for what it
  changed.
- Opens one PR per task. The description says what changed and why, how
  it was tested (commands and results), what it could not verify, and
  which issues it closes.
- **Never merges, approves or force-merges its own PR,** and never pushes
  to `main`. Merging is always a human action.
- Doesn't add AI attribution to commits or PRs (no co-author trailers or
  "generated with" footers). The human who merges owns the change.
- When changes are requested: reads every review comment and correction
  note, pushes fixes to **the same branch** (no new PR), replies to each
  comment with what it did, or why not, then re-requests review.
- Stops and asks in the PR when a note is ambiguous or would need a
  decision outside the task (clinical thresholds, security trade-offs,
  data handling). It doesn't guess.

### The human reviewer

- Reviews the diff, the tests, and the agent's claims about what was
  verified. Treat unverified claims as unverified.
- **Passes:** approve and merge by hand.
- **Doesn't pass:** choose _Request changes_. Correction notes are
  optional but make the next round faster. Inline comments on the exact
  lines work best, and a short summary in the review body says what must
  change before merge. The agent works only from what's written in the
  PR, so put everything it needs there.
- **Wrong approach entirely:** close the PR with a note explaining why,
  and open or update an issue if the work should be redone.
- Anything that changes how clinical results, confidence or citations
  are shown, or how patient data is handled in the browser, needs a
  reviewer who understands the clinical impact, not just the code.

### Repository settings that back this up

Branch protection, secret scanning and private vulnerability reporting
need a paid GitHub plan for private repositories, and the organisation is
on the free plan. Until that changes, these rules rely on discipline:

- **Merge only when CI is green and a human has reviewed the PR.** GitHub
  won't block a red or unreviewed merge, so the reviewer has to check.
- **Never force-push `main` or delete it.**
- **Give agents tokens that can push branches and open PRs but can't
  merge** (for example, a separate machine account with write access
  only to feature branches, once rulesets are available). Today agent PRs
  are opened under a maintainer's account.
- **Secrets are caught by the gitleaks step in CI and the pre-commit
  hook,** not by GitHub.

With GitHub Team, turn on:

- branch protection for `main` (require a PR, one approval, review from
  code owners and passing `checks`/`secrets`; block force pushes);
- secret scanning with push protection;
- private vulnerability reporting.

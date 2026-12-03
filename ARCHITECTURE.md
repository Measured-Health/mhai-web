# Architecture

The apps, as they are on 27 Nov 2026. For the whole system (core, NATS, the
model pipeline, the EMR service, the live host and production mode) start
with mhai-multiagent's ARCHITECTURE.md; this file explains the two apps and
how they reach the backend.

MHAI is clinical decision support. It has **two frontend apps** and **three
kinds of user**. Both apps talk only to the MHAI API (core, in
`Measured-Health/mhai-multiagent`, base path `/api/v1`), and only from their
own server (the BFF), over NATS.

| App                    | Who uses it                                         | What it does                                                                                                                                                                                                                                      | Status                                                                          |
| ---------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Clinical app**       | Clinicians, and hospital admins                     | **Clinical side:** ask questions, read evidence-checked results, give feedback, review corrections. **Hospital admin side:** manage the hospital's own staff, settings and usage                                                                  | This repo, live                                                                 |
| **Platform admin app** | Measured Health staff: platform admins and auditors | Run the service: hospitals (add, deactivate, two-person removal, single sign-on, AI model), record connections, the platform team and its activity, usage and analysis across hospitals, legal holds, system health and failed jobs, and settings | This repo, live ([ADR 0002](docs/adr/0002-separate-clinical-and-admin-apps.md)) |

The three kinds of user:

- **Clinician:** works with patients' clinical questions.
- **Hospital admin:** runs **one hospital** (for example a medical director
  or the hospital's IT lead). They invite and manage staff, set hospital
  rules, and see usage counts. A person can be both clinician and hospital
  admin. The hospital admin role alone gives **no access to consultations
  or patient data**.
- **Platform admin / auditor:** Measured Health operations. They see
  every hospital, but never clinical content. They have **no clinical
  permissions**, which matches the backend's model, so they get their own
  app on their own origin.

## 1. System context

```mermaid
flowchart LR
    clin([Clinician])
    hadm([Hospital admin])
    padm([Platform admin])
    aud([Auditor])

    subgraph web["mhai-web (this repo)"]
        subgraph capp["Clinical app · ai.measured-health.org"]
            cside["Clinical side"]
            hside["Hospital admin side"]
        end
        aapp["Platform admin app<br/>platforms.measured-health.org"]
    end

    idp["Hospital identity provider<br/>(OIDC single sign-on)"]

    subgraph api["mhai-multiagent (backend)"]
        nats["NATS<br/>(TLS + client certificate + NKey)"]
        core["Core service<br/>auth, permissions, audit"]
        wk["Pipeline worker<br/>retrieval, answer, checks"]
        emr["EMR service<br/>hospital record systems"]
        db[("Postgres<br/>row-level security")]
    end

    clin --> cside
    hadm --> hside
    padm --> aapp
    aud --> aapp
    cside -- "queries, results, feedback, corrections, alerts, patient lookup" --> nats
    hside -- "staff, hospital settings, usage (one hospital)" --> nats
    aapp -- "hospitals, AI model, connections, health, audit, analytics" --> nats
    capp -. "sign in" .-> idp
    nats --> core
    core --> db
    core -- "signed jobs" --> wk
    core -- "signed calls" --> emr
    wk --> db
```

The same picture as a sketch:

```text
 Clinician      Hospital admin               Platform admin / Auditor
     │                │                      (Measured Health staff)
     ▼                ▼                                 │
┌─────────────────────────────────┐                     ▼
│          CLINICAL APP           │          ┌──────────────────────┐
│       ai.measured-health.org    │          │  PLATFORM ADMIN APP  │
│ ┌──────────────┬──────────────┐ │          │  platforms.…         │
│ │ CLINICAL     │ HOSPITAL     │ │          │  (IP allow list)     │
│ │ ask · result │ ADMIN        │ │          │ hospitals · health · │
│ │ feedback ·   │ staff ·      │ │          │ DLQ · holds ·        │
│ │ review queue │ settings ·   │ │          │ settings · audit     │
│ │              │ usage        │ │          │                      │
│ └──────────────┴──────────────┘ │          └──────────┬───────────┘
│  one hospital only (tenant)     │                     │ MFA always
└────────────────┬────────────────┘                     │
                 └──────────────┬───────────────────────┘
                                ▼
                      ┌───────────────────┐
                      │ NATS → core       │  checks role + hospital
                      └─────────┬─────────┘  on every route
                                ▼
                 pipeline worker · EMR service · Postgres
```

## 2. Who can do what

The UI hides what a role can't do, but **the API is the enforcement
point**. The hospital admin role and hospital scoping are backend
additions (see the design spec §10).

```mermaid
flowchart TB
    subgraph C["Clinical app: clinical side"]
        c1[Ask a question]
        c2[Read result + evidence]
        c3[Agree / suggest correction]
        c4[Review others' corrections]
        c5[Profile & security]
    end
    subgraph H["Clinical app: hospital admin side"]
        h1[Staff: invite, roles, specialty, deactivate]
        h2[Reset a member's password / 2-step]
        h3[Hospital settings: review rules, 2-step, timeout]
        h4[Usage counts for the hospital]
        h5[Activity log & review oversight]
        h6[Alert settings: units, what to flag, who hears]
    end
    subgraph A["Platform admin app"]
        a0[Hospitals, SSO and AI model]
        a2[Record connections]
        a1[Platform users & roles]
        a3[Agent status & DLQ]
        a4[Legal holds]
        a5[Platform settings & retention]
        a6[Audit log + verify]
    end
    clinician((clinician)) --> c1 & c2 & c3 & c4 & c5
    hadmin((hospital admin · MFA)) --> h1 & h2 & h3 & h4 & h5 & h6
    hadmin --> c5
    admin((platform admin · MFA)) --> a0 & a2 & a1 & a3 & a4 & a5 & a6
    auditor((auditor · MFA)) --> a2 & a6
```

- **Roles combine in the clinical app:** a clinician who is also a
  hospital admin sees both sides in one sidebar. The "Hospital admin"
  group only appears with that role.
- **A hospital admin who isn't a clinician** signs in straight to the
  hospital admin side (Staff). Clinical screens redirect them there, and
  the server refuses them every clinical call.
- **Every hospital admin has two-step on:** one who signs in without it
  must set it up before reaching any page, and the server refuses the
  hospital admin calls until it is on.
- **Hospital admins are scoped to their hospital:** every staff and
  usage call is filtered by the hospital in the session. The hospital
  admin side never shows question text, results or patient details.
- **Wrong-app 403s:** only a platform account (platform admin or
  auditor) signing in to this app gets the 403 page, which says to use
  the platform admin app, with no link. Hospital admins use the hospital
  admin side here; a clinician or hospital admin signing in to the
  platform admin app is told "This account can't use the platform admin
  app." and signed out.
- **Analysis is gated, and is for two kinds of person:** hospital
  admins, and clinicians with the **Analyst** role (a hospital admin
  grants it in Staff; it needs Clinician), each for their own hospital
  only, and both need two-step. The page, its sidebar entries and its API
  paths exist only when `canUseAnalysis(user)` is true: always in the
  demo; in live mode only when the API's user says `features.analysis` and
  the server's `ANALYSIS_SIGNED_OFF` is exactly `true` (the proxy checks it
  on every call and answers 404 `not_found` otherwise). Platform accounts
  never see it.
- **Named access is gated twice.** `canUseNamedAccess(user)` is
  `canUseAnalysis(user)` and `features.named`: always in the demo; in live
  mode only when the API's `named_access` flag is on and the server's
  `NAMED_ACCESS_SIGNED_OFF` is exactly `true`. With the key off the proxy
  answers `hospital/clearances*`, `analysis/named-access` and
  `analysis/clearance/me` with 404 before reading the session, and refuses a
  named patient list with 403 `named_access_off`. The backend switch (Off,
  Letters only, On) stays the authority; the app only reads it. The Named
  access entry is in the Hospital admin group after Analysis and shows only
  to a hospital admin who passes the gate (`canOpenNamedAccess`).
- **Two abilities were added with the EMR screens.** A platform admin
  manages record connections (add, edit, test, switch on and off, each
  change but testing with their own two-step code); an auditor reads them
  and the proxy refuses their writes. A hospital admin edits the hospital's
  alert settings (no extra code); a clinician sees the alerts sent to them and, when the hospital uses it, the hospital queue.
- **Researcher** has no endpoints yet, so it has no app.

## 3. Repository layout

The repo is npm workspaces. The apps are deployed separately but share
packages.

```text
mhai-web/
├── apps/
│   ├── clinical/        the clinical app (@mhai/clinical)
│   └── platform/        the platform admin app (@mhai/platform)
├── packages/
│   ├── tokens/          colours, type, radius, shadows (design v3)
│   ├── ui/              shared components (@mhai/ui)
│   └── api-client/      shared API, session and two-step helpers
│                        (@mhai/api-client)
├── scripts/             bundle check and repo tests
├── design/              approved designs (v2 mockup, v3 boards, brand assets)
├── docs/                adr/ decisions, specs/ design specs, plans/
└── ARCHITECTURE.md
```

```mermaid
flowchart LR
    tokens[packages/tokens] --> clinical[apps/clinical]
    tokens --> platform[apps/platform]
    ui[packages/ui] -.-> clinical
    ui -.-> platform
    apic[packages/api-client] -.-> clinical
    apic -.-> platform
    clinical -. never imports .- platform
```

Neither app imports from the other. Shared code lives only in `packages/`.
Two checks keep it that way:

- an ESLint rule blocks imports between `apps/clinical` and `apps/platform`;
- `npm run check:bundle` scans the clinical build for the platform marker,
  so platform code cannot ship to clinicians.

## 4. Clinical app

### 4.1 Screen map

The full designs are in `design/v3/`, and the spec is
`docs/specs/2026-10-13-ui-design-v3.md`.

```mermaid
flowchart TD
    login[Sign in] -->|SSO or password| mfa[Two-step code]
    login --> first[First sign-in:<br/>terms → 2-step setup → backup codes]
    first --> home
    mfa --> home[Home / first visit]
    home --> form[New consultation form]
    form -->|Analyse| proc[Analysing]
    proc --> res{Result}
    res -->|PASS| high[High confidence]
    res -->|REGENERATE| caution[Use with caution]
    res -->|ESCALATE or degraded| review[Needs review]
    res -->|failed| failed[Couldn't complete]
    high & caution & review --> fb[Agree / suggest correction]
    high & caution & review --> exp[Copy / print / PDF]
    failed -->|Try again| proc
    home --> rq[Review corrections queue]
    home --> acct[Account menu]
    acct --> prof[Profile & security]
    acct --> mine[My corrections]
    acct --> help[Help & shortcuts]
    home -->|hospital admin role| hstaff[Staff]
    hstaff --> hinv[Invite staff]
    hstaff --> hmem[Staff member panel]
    home -->|hospital admin role| hset[Hospital settings]
    home -->|hospital admin role| huse[Usage]
    home -->|hospital admin role| hact[Activity & review oversight]
    home -->|hospital admin or Analyst| ana[Analysis]
```

Wireframe of the desktop layout:

```text
┌────────────┬──────────────────────────────────────┬──────────────────┐
│ [M] logo   │ Chest pain, 54 M   URGENT  [▣ panel] │ Evidence & safety│
│ + New      ├──────────────────────────────────────┤                  │
│ ⌕ ⌘K       │  ICD-10 I20.0      ▂▃▅▇ High conf.   │ Safety checks    │
│ ⇄ Review 3 │  Unstable angina                     │  ✓ ✓ ✓           │
│            │  summary…                            │ Why this conf.   │
│ TODAY      │  • step  [✓ AHA 2021]                │  ▬▬▬▬▬▬▬ 92%     │
│ ♥ Chest…   │  • step  [ⓘ needs review]            │ Sources          │
│ ◐ Febrile… │                                      │  ┌────────────┐  │
│            │  [I agree] [Suggest correction] [⧉▾] │  │ AHA 2021 ✓ │  │
│ DR Reyes   │  Completed in 11.8 s                 │  └────────────┘  │
│ ⌂ Hospital │                                      │                  │
└────────────┴──────────────────────────────────────┴──────────────────┘
  256 px              flexible                          330 px
  tablet: 76 px rail · portrait: panel → bottom sheet · mobile: drawer + sheets
```

### 4.2 Inside the app

```mermaid
flowchart LR
    subgraph browser["Browser"]
        ui["Screens & components<br/>(layout, form, processing,<br/>result, evidence, feedback, review)"]
        q["TanStack Query<br/>(in-memory cache only)"]
        mock["Mock adapter<br/>NEXT_PUBLIC_USE_MOCK"]
    end
    subgraph next["Next.js server (same origin)"]
        bff["Route handlers /api/*<br/>hold the session in an httpOnly cookie"]
    end
    ui --> q
    q -->|mock mode| mock
    q -->|live| bff
    bff -->|"NATS api.v1.&lt;app&gt; (BACKEND_TRANSPORT=nats)"| nats["NATS"]
    nats --> gw["MHAI API /api/v1 (core)"]
    bff -.->|"HTTP, until the switch"| gw
```

- **Transport (ADR 0005):** the BFF reaches core through one `fetch`-shaped
  function per app (`createBackendFetch`, `@mhai/api-client/server/backend-fetch`),
  switched by `BACKEND_TRANSPORT`. On `nats`, each call is one request on
  `api.v1.clinical` or `api.v1.platform` as the app's own NKey user, with
  `Mhai-Method`, `Mhai-Path`, `Mhai-Timeout-Ms` and core's six request
  headers; the reply's status is `Mhai-Status-Code`. The connection is
  server only (`server-only`, an ESLint rule and `check:no-nats`). Any
  failure is 503 `unavailable` at the browser, as on HTTP. The HTTP
  transport (with `X-MHAI-Service`) goes once core turns its HTTP API off.
  The live site uses `nats`. When the backend is in production mode the
  connection is TLS with the app's own client certificate as well as its
  NKey (section 6).

- **Session:** the Next.js server keeps the API token in an `httpOnly`,
  `Secure`, `SameSite=Strict` cookie and forwards calls to the API. Browser
  JavaScript never sees the token (ADR 0001: "keeping tokens server-side").
- **Types:** generated from the backend's committed `openapi.json`, never
  written by hand.
- **Mock mode:** the same client interface, backed by four example
  results (PASS, REGENERATE, ESCALATE, FAILED). This lets the UI be built
  before the API is live.
- **No patient data in storage:** the query cache is memory-only, and so
  are drafts and session history. Nothing goes in `localStorage`,
  IndexedDB or a service-worker cache, except the encrypted offline outbox
  of unsent questions and feedback (see CONTRIBUTING). Sign-out and the
  idle timeout clear memory.

### 4.3 Signing in

```mermaid
sequenceDiagram
    actor U as Clinician
    participant W as Clinical app (Next.js server)
    participant A as MHAI API
    participant I as Hospital IdP

    alt Hospital account (SSO)
        U->>W: Continue with hospital account
        W->>A: GET /auth/oidc/login
        A-->>U: redirect to IdP
        U->>I: sign in
        I-->>A: /auth/oidc/callback
        A-->>W: redirect with one-time code (60 s)
        W->>A: POST /auth/oidc/exchange {code}
    else Username and password
        U->>W: username + password
        W->>A: POST /auth/login
        opt MFA required
            A-->>W: {mfa_required, mfa_token}
            U->>W: 6-digit code
            W->>A: POST /auth/mfa/challenge
        end
    end
    A-->>W: access token (15 min)
    W-->>U: httpOnly session cookie
    loop while active (token a quarter of the idle limit old, at most 5 min), or on the next use after the token expired
        W->>A: POST /auth/refresh
    end
    Note over U,W: hospital's idle timeout (5 min to 2 h, 30 by default): countdown 2 min before, then sign out
```

- **Two-step for everyone.** Each account has **one renewable backup
  code**. When it is used, core replaces it and the app shows the new code
  once, with **Copy** and a 3-2-1 countdown before **Continue** works
  (`@mhai/ui/auth/save-backup-code`). The new code comes in the challenge
  reply after sign-in, or in a response header after a step-up.
- **A new phone:** Profile & security moves two-step to a new authenticator
  (`/auth/mfa/replace`, with the current code or the backup code).
- **Security notice emails** (password changed or reset, two-step turned
  on or moved, backup code used or made) are sent by the backend.
- **Messages that didn't go:** 503 `no_delivery` means email isn't set up
  and nothing changed; 424 `not_delivered` means the change was saved but
  the email didn't go through ("Saved, but the email didn't go through").

### 4.4 Asking a question

```mermaid
sequenceDiagram
    actor U as Clinician
    participant W as Clinical app
    participant A as MHAI API
    participant K as Worker

    U->>W: Analyse (form valid)
    W->>A: POST /queries
    A-->>W: 202 {query_id, queued}
    A->>K: job
    loop every ~2 s until completed or failed
        W->>A: GET /queries/{id}
        A-->>W: {status, progress, current_stage}
        W-->>U: step list + progress bar
    end
    W->>A: GET /queries/{id}/result
    A-->>W: ClinicalResultOut
    W-->>U: result state (see 4.5)
```

### 4.5 Which result state to show

```mermaid
flowchart TD
    r[ClinicalResultOut] --> d{degraded?}
    d -->|yes| NR["Needs review<br/>red banner · no confidence"]
    d -->|no| dec{decision}
    dec -->|ESCALATE| NR
    dec -->|REGENERATE| UC["Use with caution<br/>amber pill + banner"]
    dec -->|PASS| HC["High confidence<br/>green pill"]
    s[status = failed] --> F["Couldn't complete<br/>Try again"]
    r --> n{l3_nli.model_loaded?}
    n -->|false| RA["+ reduced-accuracy notice"]
```

Citation tags follow `Citation.action`: PASS shows a green "verified" tag,
FLAG an amber "needs review" tag, and REDACT a red "removed" tag with the
text struck through.

### 4.5a Interactive consultations (follow-ups and requests for details)

Design: mhai-multiagent `docs/specs/2026-12-01-interactive-consultations-design.md`
(§4, §6.5, §9); core OpenAPI 1.51.0. On by default for every hospital
(owner, 2 Dec 2026); while core answers 404 (switched off) the screen is
the single answer above.

```mermaid
sequenceDiagram
    actor U as Clinician
    participant W as Clinical app (BFF)
    participant A as MHAI API
    W->>A: GET /queries/{root}  (status gains outcome)
    alt outcome = answer
        W->>A: GET /queries/{root}/result
    end
    W->>A: GET /queries/{root}/thread  (polled while busy)
    A-->>W: ThreadOut (read by lib/thread/read.ts, fail closed)
    U->>W: follow-up, or Submit details
    W->>A: POST /queries/{root}/turns {kind, ...} + Idempotency-Key
    loop each answered turn
        W->>A: GET /queries/{turn}/result
    end
```

- **Thread view** (`components/thread/`): turn 0 is today's result card;
  each later turn shows the clinician's words or "Details added: ...",
  "Asked after: answer N" and its own card from `toResultView`, with its own
  feedback bar (`FeedbackIn.query_id` = the turn). Selecting a turn switches
  the evidence dock. The composer (1,000 characters) is disabled while a
  turn runs; a red flag replaces it with the red-flag message; other closed
  reasons offer a new consultation pre-filled with the first question's own
  form.
- **Escalated turns** follow the single-answer rule: the review banner, the
  draft under "Possible assessment · not verified", never a confidence
  level.
- **Requests for details** are rendered generically from the catalogue
  `input` core sends (`number`, `age`, `choice` with `extra`, `checklist`
  with `none`, `fields` with `min_filled`), each with "Not available"; the
  form (`lib/thread/clarify-form.ts`) checks the same bounds, core decides
  (422 `clarification_mismatch`). Never model text.
- **Readers fail closed:** an unknown turn kind is not shown; an unknown
  outcome or input type shows a "can't be shown" line and no form; an
  unknown thread state is closed; a malformed frame is "couldn't load".
- **Print and export** cover the whole thread (`components/feedback/thread-export.ts`
  over `toExportModel`); Shift+C copies the selected turn only.
- **Offline:** the outbox kind `turn` (see CONTRIBUTING), one waiting turn
  per consultation, only on a sent first question with a finished latest
  turn.
- **BFF shapes:** `GET queries/{id}`, `GET queries/{id}/result`,
  `GET queries/{id}/thread`, `POST queries`, `POST queries/{id}/turns`
  (strict body, key required) and `POST clarifications/{id}/rating`;
  nothing else under either.

### 4.6 Corrections need two clinicians

```mermaid
sequenceDiagram
    actor A as Clinician A
    actor B as Clinician B
    participant W as Clinical app
    participant API as MHAI API

    A->>W: Suggest correction (what + why)
    W->>API: POST /feedback {action: correct}
    API-->>W: {pending_review, correction_id}
    B->>W: Review corrections
    W->>API: GET /corrections?status=pending
    Note over W,API: A's own corrections are never listed for A
    B->>W: Approve
    W->>API: POST /corrections/{id}/approve
    API-->>W: approved → recorded for a later, reviewed training run
    Note over A,W: A sees the outcome in My corrections
```

Rejecting with a reason, withdrawing, "My corrections", your recent
decisions and the feedback stats use an assumed contract until the backend
defines them (design spec §10 item 1). After Approve, the reviewer has 10
seconds to undo; the approval is sent when that window ends or when they
leave the page, whichever comes first.

### 4.7 Hospital admin side

Designs: `design/v3/hospital-admin.html`.

Routes: `/admin/staff`, `/admin/settings`, `/admin/usage`,
`/admin/activity` and `/admin/activity/oversight`. The calls go through the
same-origin proxy to `/api/v1/hospital/*`, which forwards only the exact
shapes the admin client uses, and only for a session with the hospital
admin role and two-step on (otherwise 403 `mfa_required`). Removing a
person sends the admin's own two-step code in the `DELETE` body. Until the
backend defines them, the calls follow the assumed contract in the design
spec §10 item 3.

| Screen             | What it does                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff              | Everyone at the hospital: roles, specialty, status, sign-in method, last active. Filters surface problems such as "Two-step not set up"                                                                                                                                                                                                                                                        |
| Invite staff       | One person or a pasted list, with a role and a specialty. With hospital single sign-on they just sign in; otherwise they get an email invite (7 days) and go through first sign-in                                                                                                                                                                                                             |
| Staff member panel | Change roles and specialty, set who can review corrections, send a password reset, reset two-step, deactivate, remove (needs the admin's own two-step code). You can't remove your own admin role                                                                                                                                                                                              |
| Hospital settings  | Review turnaround and reviewer rules, two-step policy for clinicians, idle timeout, "trust this device", follow-up questions (the five limits under Measured Health's ceilings, raising one needs step-up; "Switch off" at once with no code), and SSO status (read-only; Measured Health configures it)                                                                                       |
| Usage              | Counts only: consultations, active clinicians, the confidence mix, agreement rate, review time and specialty breakdown. CSV export                                                                                                                                                                                                                                                             |
| Alert settings     | `/admin/alerts`: the records connection's status (state, source labels and last update only), then three sections saved one at a time: units covered, what to flag (a level per kind of result) and who gets alerts (the hospital queue, named clinicians). A stale version reads "Changed by someone else"; saving with no queue and nobody named is refused. Each save is one Activity event |
| Activity           | A log of sign-ins, consultations (specialty and confidence only), feedback, review decisions, account changes and flagged security events; plus review oversight: overdue corrections, reviewer coverage, remind, assign a reviewer                                                                                                                                                            |

```text
┌────────────┬──────────────────────────────────────────────────────┐
│ [M] logo   │ Staff · Pilot Hospital                [＋ Invite]   │
│ + New      ├──────────────────────────────────────────────────────┤
│ ⇄ Review 3 │ ⌕ search   All 48 · Active 44 · Invited 2 · ⚠ 1      │
│ HOSPITAL   │ NAME          ROLES             SPECIALTY  STATUS    │
│ ADMIN      │ Dr. Reyes     Clinician·Admin   Int. Med   Active    │
│ ☺ Staff    │ Dr. Mensah    Clinician         Cardiology ⚠ 2-step  │──► member panel
│ ⚙ Settings │ Dr. Adeyemi   Clinician         Paeds      Invited   │
│ ≋ Activity │ …                                                    │
│ ▤ Usage    │                                                      │
│ TODAY …    │                                                      │
│ DR Reyes   │                                                      │
└────────────┴──────────────────────────────────────────────────────┘
```

Every hospital admin action is written to the audit log with the actor
and the hospital.

### 4.8 Notifications and patient alerts

Spec: `docs/specs/2026-10-17-notifications-design.md`. Clinicians only.

- **One bell** in the top bar: new patient alerts plus decisions on your
  corrections, in one count. Its panel shows the latest of both and "See
  all".
- **Routes:** `/notifications` (Patient alerts: New, Handled, Dismissed,
  severity and, with more than one connected system, source) and
  `/notifications/corrections` (decisions on your corrections).
- **Calls:** through the same-origin proxy to `/api/v1/alerts*` and
  `/api/v1/me/notification-settings`, exactly the shapes the alerts client
  uses, for clinicians only. Until the backend defines them, they follow the
  assumed contract in the UI design spec
  (`docs/specs/2026-10-13-ui-design-v3.md`) §10 item 20 and the
  notifications design §9. A 409 `already_handled` keeps only who and
  when.
- **Pop-ups:** the first check after sign-in is a baseline. Critical always
  pops up (assertive live region); Urgent, Info and decisions follow the two
  switches in Profile & security → Notifications.
- **Routing and evidence:** each alert says who it was sent to (`routing`:
  "For you" and/or "Hospital queue"; missing means for you) and can carry
  up to three pieces of evidence under each likely cause. A queue-only
  Urgent or Info alert counts on the bell and lists under Hospital queue but
  does not pop up; a queue-only Critical one does. The alert list can filter
  by "Sent to". Alerts never go to patients.
- **EMR-agnostic** ([ADR 0003](docs/adr/0003-many-emr-systems.md)): the
  frontend never talks to an EMR, names a vendor or builds a record link; it
  follows the backend's `emr_link` ("Open patient record") and shows the
  hospital's `source_label`.
- **Privacy:** patient names and MRNs stay in memory (query cache, React
  state, pop-ups), never in storage or the URL, and clear on sign-out. "Ask
  MHAI about it" copies no identifiers into the consultation.

### 4.9 Analysis

Route: `/analysis`, outside `/admin` because analysts are not admins.
Sidebar: a hospital admin sees it once, in the "Hospital admin" group after
Usage ("Conditions and trends"); an analyst who is not an admin sees it under
Review. The calls go through the same-origin proxy to `/api/v1/analysis/*`
(GET only, the exact shapes the client uses). Five views (Prevalence and
trends, Who is affected, Co-occurring conditions, Findings and alerts, MHAI
quality) share one set of filters held in React state; nothing goes in the
URL, the title or storage. Every count is read under the small-group rule
(`lib/analysis/guards.ts`): a value the server should have hidden fails that
view closed. **See patients** opens a de-identified list (level 1) that is
never exported or kept, and each opening is logged in the hospital's
activity. Sample data only; it needs clinical, privacy and legal sign-off
before live use (see the README).

**Names (level 2).** Where `useNamedAccessOn()` holds (the switch reads On
and the person passes `canUseNamedAccess`), the patients panel offers
**Show names** to someone `GET analysis/clearance/me` says is covered, and
otherwise the line "Named access needs a clearance letter. Ask your hospital
admin." The purpose (and its note) goes in the body of
`POST analysis/patients/named` with an `Idempotency-Key` fixed when the view
opens, so a refetch replays the same recorded view and the purpose is never
in a URL. The rows live in a query with `gcTime: 0` and in component state,
under the banner and a viewer-and-time watermark; the view is `print:hidden`
and has no copy or export. `NamedView` ends them, with the reason, at
`named_until` (a timer and a one-second clock check), on any change in the
30-second `clearance/me` check (or a failure of it other than the network),
on a 403 `clearance_ended`, `not_cleared` or `named_access_off`, on a filter
or group change and on sign-out; the query is then removed. A 409 `expired`
or 422 `idempotency_mismatch` is a plain error ("Couldn't load named
patients" with **Try again**), not an end of access.

### 4.10 Named access

Route: `/admin/named-access`, in the Hospital admin group after Analysis
("Clearance letters"). It lists the hospital's clearance letters (a table
from `md`, cards below), with the server's `today` and `max_end_date`, and
opens one in a side panel (a sheet on a phone) to view, revoke, remove a
person or renew; **Upload a letter** is a dialog (a sheet on a phone). The
open letter is held in React state, never the URL. Writes take the admin's
two-step code and an `Idempotency-Key`; a revoke sends the letter's
`version`. A letter's pages are fetched one at a time through the proxy
(`image/png` or `image/jpeg` only, `no-store`), held as a Blob in component
state and shown through an object URL that is revoked when the page changes
or the viewer closes. Nothing about a letter reaches storage, a cache or the
URL. A person's Staff panel shows their named access, worked out from the
letter list, and warns before a change that would end it; when the letters
fail to load it says "Couldn't load named access" with **Try again**.

## 5. Platform admin app

`apps/platform` (`@mhai/platform`) is for Measured Health staff: platform
admins and auditors. It is live against core's platform routes; the
contract it was built on is in
[the platform admin spec, §13](docs/specs/2026-10-17-platform-admin-design.md).
Where core doesn't serve a route yet (501), the screen says "Not available
yet": team invites, notifications, platform settings and named access.
Activating a new hospital is still core's CLI only. Audit exports stay off
until legal sign-off.

| Page        | What it does                                                                                                                                                                                                                                                                                               | Who                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Hospitals   | List, search, add a hospital and invite its first admin (with the admin's own two-step code)                                                                                                                                                                                                               | platform admin (auditors read)                |
| Hospital    | Details, deactivate and reactivate (with the deactivation record), single sign-on, AI model (cloud provider, budget, our own model), follow-up questions (position, limits and ceilings; step-up only when raising), two-person removal with retention and legal-hold checks, recent actions               | platform admin (auditors read)                |
| Connections | Every hospital's patient record connections with state filters (`?state=`), a connection's page (status, test, switch on and off, settings, last day's problems), and Add a connection. Credentials are write-only: "Set · {date}" or "Not set", never shown again; also a section on each hospital's page | platform admin (auditors read)                |
| Usage       | What changed, the tabs and a CSV, in counts only; follow-ups                                                                                                                                                                                                                                               | platform admin (auditors read)                |
| Analysis    | Counts and rates of conditions, who is affected, co-occurring conditions, findings and alerts, and MHAI quality across hospitals or for one, with filters, a fair comparison and a CSV; every visit and download is recorded, and its access trail is on Activity                                          | platform admin (auditors read the trail only) |
| Clearances  | Hospitals' clearance letters: the queue, a safe page viewer, verify, reject and revoke with a code, and the named-access switch (two-person raise, one-person lower)                                                                                                                                       | platform admin (auditors read)                |
| Legal holds | The holds list and filters, place a hold, a hold's page with edit and two-person lift and undo; also a section on each hospital's page                                                                                                                                                                     | platform admin (auditors read)                |
| System      | Health (overall, parts, times, errors; refreshes every 30 s) and Failed jobs (retry, cancel with a code), in counts only                                                                                                                                                                                   | platform admin (auditors read)                |
| Settings    | Retention periods (longer at once, shorter with a preview and a second admin), triage on and off, clearing unapproved learning data, pause clean-up, and the changes waiting for approval                                                                                                                  | platform admin (auditors read)                |
| Team        | Invite, change role, remove (never your own row)                                                                                                                                                                                                                                                           | platform admin (auditors read)                |
| Activity    | Every platform action, newest first, by hospital                                                                                                                                                                                                                                                           | both                                          |
| Audit log   | Every entry in the log newest first (in words, from the kinds core sends; an entry without a known kind shows as "can't be displayed"), named access, exports, and the integrity check; reads are recorded                                                                                                 | both                                          |
| Account     | Password, the backup code, a new authenticator, signed-in devices                                                                                                                                                                                                                                          | both                                          |

When the service is having problems, a warning with **View health** shows on every page except Health itself.

```text
browser ──> platforms.measured-health.org (IP allow list)
              Next.js: pages + /api/auth/* + /api/v1/[...path] proxy
                 │  sealed httpOnly cookie holds the platform token
                 ▼
            NATS api.v1.platform (user bff_platform) ──> core /platform/*
```

**Rules:**

- **Two-step always.** Every platform account signs in with a two-step
  code; there is no skip and no "trust this device". Deactivate,
  reactivate, request or approve removal, and removing a team member also
  need the person's own code at the time.
- **60-minute idle limit**, on the screen and on the server: a warning at
  58 minutes, signed out at 60. The session outlives core's 15-minute
  token: activity renews it, and an expired one is renewed on the next use
  within the limit.
- **The proxy allows only the calls the app makes:** exact methods and
  paths, opaque ids, writes only from the app's own pages, and auditors
  never write (403). The token never reaches browser JavaScript.
- **It never shows patient data**, and keeps nothing in browser storage.
- **Its own origin** (`platforms.<domain>`), behind an IP allow list, with
  its own cookie and a strict CSP with a fresh nonce on every page.
- **Sidebar order:** Hospitals, Connections, Usage, Analysis, Clearances,
  Legal holds, System, Settings, Team, Activity, Audit log, Account. Analysis
  appears only for a platform admin, only when `GET platform/analysis/status`
  says `aggregates_enabled`, and carries a "Sample data" sign while the data
  is sample. While the status loads or fails it stays hidden.
- **Analysis gate.** In live mode the proxy answers 404 `not_found` to every
  `platform/analysis/*` shape unless `ANALYSIS_SIGNED_OFF` is exactly
  `"true"` (12b adds the patients path, which also needs
  `ANALYSIS_PATIENT_VIEWS_SIGNED_OFF`), before it reads the session. The
  gate can only keep things off. An auditor's `platform/analysis/*` read is
  403 `forbidden` before upstream, and `/analysis` sends them to
  `/activity?tab=analysis-access`. A 403 `analysis_off` keeps the page off
  for the session.
- **Small-group guards are shared.** `@mhai/ui/guards` holds the strict
  small-group rule ("Fewer than 5" for 1 to 4, hidden rates, sums that give a
  hidden member away, whole and part pairs) used by Analysis in both apps;
  `apps/clinical/lib/analysis/guards.ts` re-exports it. Usage keeps its own
  looser local helpers (`usage-guards.ts`). A value the server should have
  hidden fails the whole view closed ("Couldn't load {view}").
- **Shared look, separate code:** the same tokens and `@mhai/ui`
  components as the clinical app, a "Platform" label beside the logo, a
  `bloom` page header, tables on desktop and cards on phones. It never
  imports from the clinical app.

## 6. Deployment

Both apps run on the live host with the backend (one server; the whole
picture is in mhai-multiagent's ARCHITECTURE.md, section 3). Run-book:
`deploy/README.md`, "Live site".

```text
browser ──https──> nginx (host) ──> web-live-proxy ──> web-live ──┐
browser ──https──> nginx (host, IP allow list) ──> platform-live-proxy ──> platform-live ──┤
                                                                   network mhai-bff (internal)
                                                                   ▼
                                                    NATS ──> core (mhai-multiagent)
```

- **Each app is its own Next.js build and container**, so they can be
  released and rolled back on their own. nginx on the host ends TLS; a small
  proxy container in front of each app passes the client address for the
  per-IP sign-in limits.
- **The apps reach only NATS**, on the internal `mhai-bff` network, as
  their own NKey users (`bff_clinical`, `bff_platform`).
- **Production mode (#128).** When the backend is in production mode (it
  is, since 27 Nov; its marker `/srv/mhai-backend/production-mode`), NATS
  takes TLS only and checks a client certificate. The deploy then adds
  `deploy/compose.nats-tls.yml` and `deploy/compose.platform.nats-tls.yml`:
  `MHAI_DEPLOY_ENV=production`, `NATS_URL=tls://mhai-nats:4222`, and each
  app's CA, certificate and key (issued by the backend's
  `production/enable-production.sh`) as compose secrets. A password is
  refused; the NKey stays.
- **"Deploy demo"** (`.github/workflows/deploy.yml`) runs on every green
  `main`. With `SITE_MODE=live` it builds the live images, refuses to run
  unless the backend has marked the host live (so deploy the backend first),
  starts both apps and checks each through its proxy. A host the backend
  marked live never gets the demo back.
- Real patient data still waits on the go-live sign-offs in
  mhai-multiagent's TODO.md.

## 7. Cross-cutting rules

These are in CONTRIBUTING.md and apply to both apps:

- plain-language wording, never backend terms;
- an escalated or degraded result always shows the review banner;
- no patient data in logs, storage or analytics;
- API types are generated, never handwritten;
- the client never sends user ids;
- confidence is never shown by colour alone;
- keyboard and screen-reader support;
- `prefers-reduced-motion` is respected;
- every page carries the same security headers, from each app's `proxy.ts`
  through `@mhai/api-client/server/security-headers`: a strict CSP with a
  fresh nonce (so every page renders per request: no `cacheComponents`), no
  framing, `nosniff`, a referrer policy, a Permissions-Policy and, in
  production, HSTS.

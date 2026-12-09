// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const unauthorized = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/events", () => ({ reportUnauthorized: unauthorized }));
const jar = vi.hoisted(() => ({
  get: () => undefined,
  set: () => {},
  delete: () => {},
}));
vi.mock("next/headers", () => ({ cookies: async () => jar }));

import { ApiError } from "@mhai/api-client/errors";
import { DELETE, GET, PATCH, POST, PUT } from "@/app/api/v1/[...path]/route";
import type { AnalysisQuery } from "./analysis-contract";
import { buildGuardrails } from "./analytics-fixtures";
import { TooManyRowsError } from "./audit-contract";
import { BlockedError, type PlatformClient } from "./contract";
import { createLivePlatformClient } from "./live";
import { sampleInteractive } from "./interactive-fixtures";

const fetchImpl = vi.fn<typeof fetch>();
const client = () => createLivePlatformClient({ fetchImpl });
const call = (n = 0) => fetchImpl.mock.calls[n] as [string, RequestInit];
const reply = (make: () => Response) =>
  fetchImpl.mockImplementation(async () => make());
beforeEach(() => {
  fetchImpl.mockReset();
  unauthorized.mockReset();
  reply(() => Response.json({}));
});

const K = { idempotencyKey: "key-1" };
/** A guardrail reply for October 2026, as the mock builds it. */
const guardrails = () =>
  buildGuardrails("month", Date.parse("2026-11-11T09:30:00.000Z"));
const GUARDRAILS = () => Response.json(guardrails());
/** An Analysis query with most things unset: a null is never sent. */
const ANALYSIS_Q: AnalysisQuery = {
  scope: "hospital",
  hospital: "h_pilot",
  period: "6m",
  condition: "e11",
  age_band: null,
  sex: "female",
  setting: null,
  specialty: null,
  location: null,
  source: null,
};
const CODE = { mfa_code: "123456" };
type Row = [
  name: string,
  run: (c: PlatformClient) => Promise<unknown>,
  method: string,
  path: string,
  body: unknown,
  /** The reply when `{}` won't do: a file of a type it accepts, or JSON. */
  file?: () => Response,
];
const csv = () =>
  new Response("a,b\n", { headers: { "Content-Type": "text/csv" } });
const png = () =>
  new Response(new Uint8Array([137, 80, 78, 71]), {
    headers: { "Content-Type": "image/png" },
  });
/** A letter as the server sends it: with its hospital's day. */
const LETTER = () => Response.json({ id: "cl_wait", today: "2026-10-23" });
const LETTERS = () =>
  Response.json({
    clearances: [{ id: "cl_wait", today: "2026-10-23" }],
    next_cursor: null,
  });
/** A record connection exactly as core openapi 1.20.0 sends it (synthetic). */
const coreConnection = (over: Record<string, unknown> = {}) => ({
  id: "emr_hv1",
  hospital: { id: "h_pilot", name: "Pilot Hospital" },
  type: "fhir_r4",
  type_label: "FHIR R4 server",
  source_label: "Main record",
  enabled: false,
  health: "never",
  last_test: null,
  last_sync: null,
  errors_24h: 0,
  paused: false,
  credentials_missing: false,
  base_url: "https://records.pilot-hospital.example/fhir",
  settings: { client_id: "a" },
  credentials: [{ key: "private_key", set_at: "2026-11-14T03:00:00Z" }],
  errors: [],
  updated_by: null,
  updated_at: null,
  version: 1,
  poll_seconds: 300,
  private_network: false,
  private_cidrs: [],
  ...over,
});
const CONNECTION = () => Response.json(coreConnection());

// The platform admin replies exactly as core 1.25.0 and 1.26.0 send them
// (synthetic).
const U1 = "0b8a3c1e-5d2f-4a6b-9c7d-1e2f3a4b5c6d";
const U2 = "7f6e5d4c-3b2a-4109-8f7e-6d5c4b3a2918";
const coreSummary = (over: Record<string, unknown> = {}) => ({
  id: U1,
  name: "Synthetic North Hospital",
  short_code: "SNH",
  status: "active",
  staff_count: 12,
  sso_enabled: false,
  created_at: "2026-01-02T09:00:00Z",
  last_activity_at: null,
  legal_holds_active: 1,
  ...over,
});
const coreHospital = (over: Record<string, unknown> = {}) => ({
  ...coreSummary(),
  country: "",
  time_zone: "Africa/Lagos",
  email_domains: [],
  version: 1,
  deactivation: null,
  first_admin: null,
  removal: null,
  admins: [{ name: "Synthetic Admin", email: "admin@north.example" }],
  legal_holds: [
    {
      id: U2,
      scope: { from: null, to: null },
      reference: "LH-2026-0042",
      status: "active",
      review_on: "2027-05-01",
    },
  ],
  ...over,
});
const coreMember = (over: Record<string, unknown> = {}) => ({
  id: U1,
  name: "Synthetic Auditor",
  email: "auditor@mh.example",
  role: "auditor",
  status: "active",
  mfa_enabled: true,
  last_sign_in_at: null,
  is_you: false,
  version: 2,
  ...over,
});
const coreEvent = (over: Record<string, unknown> = {}) => ({
  id: "41",
  at: "2026-11-14T09:00:00Z",
  actor: { id: U1, name: "Synthetic Admin" },
  action: "hold_placed",
  hospital: { id: U2, name: "Synthetic North Hospital" },
  target: "LH-2026-0042",
  detail: "court_case",
  ...over,
});
const coreHold = (over: Record<string, unknown> = {}) => ({
  id: U2,
  hospital: { id: U1, name: "Synthetic North Hospital" },
  scope: { from: null, to: null },
  reason: "court_case",
  reference: "LH-2026-0042",
  asked_by: null,
  note: null,
  placed_by: { id: "cli", name: "Provisioning command line" },
  placed_at: "2026-11-01T09:00:00Z",
  review_on: "2027-05-01",
  status: "lift_requested",
  lift: {
    id: U1,
    kind: "hold_lift",
    requested_by: { id: U1, name: "Synthetic Admin" },
    requested_at: "2026-11-10T09:00:00Z",
    reason: "case_closed",
    requested_by_you: false,
    expires_at: "2026-11-17T09:00:00Z",
    note: null,
    authority: "CT-2026-0091",
    records_due: null,
    due_after: null,
    approved_by: null,
    approved_at: null,
    released_on: null,
  },
  stopped_removal: false,
  version: 2,
  ...over,
});
const coreHoldDetail = (over: Record<string, unknown> = {}) => ({
  ...coreHold(),
  history: [
    {
      at: "2026-11-01T09:00:00Z",
      actor: { id: "cli", name: "Provisioning command line" },
      action: "placed",
      detail: null,
    },
  ],
  ...over,
});
const json = (v: unknown) => () => Response.json(v);
const HOSPITALS = json({ hospitals: [coreSummary()], next_cursor: null });
const HOSPITAL = json(coreHospital());
/** A first admin's invite as core 1.38.0 sends it (synthetic). */
const CORE_DEACTIVATION = {
  by: { id: U2, name: "Synthetic Platform Admin" },
  at: "2026-11-25T20:00:00Z",
  reason: "other",
  note: "Test hospital, no longer needed.",
};
const CORE_INVITE = {
  invite_id: U2,
  name: "Synthetic First Admin",
  email: "first.admin@north.example",
  status: "pending",
  sent_at: "2026-11-24T09:00:00Z",
  expires_at: "2026-11-27T09:00:00Z",
};
/** A hospital just added in the app, as core 1.38.0 replies. */
const coreAdded = () =>
  coreHospital({
    status: "setup_incomplete",
    staff_count: 1,
    country: "NG",
    email_domains: ["north.example"],
    first_admin: CORE_INVITE,
    admins: [],
    legal_holds_active: 0,
    legal_holds: [],
  });
const ADDED = json(coreAdded());
const TEAM = json({ members: [coreMember()] });
const MEMBER = json(coreMember());
const ACTIVITY = json({ events: [coreEvent()], next_cursor: "40" });
const HOLDS = json({ holds: [coreHold()], next_cursor: null });
const HOLD = json(coreHoldDetail());
const PREF = json({ mode: "off", version: 1 });
const CONNECTIONS = () =>
  Response.json({
    connections: [
      Object.fromEntries(
        Object.entries(coreConnection()).filter(
          ([k]) =>
            ![
              "base_url",
              "settings",
              "credentials",
              "errors",
              "updated_by",
              "updated_at",
              "version",
              "poll_seconds",
              "private_network",
              "private_cidrs",
            ].includes(k),
        ),
      ),
    ],
    not_connected: [{ id: "h_west", name: "Westfield Clinic" }],
  });
const TYPES = () =>
  Response.json({
    types: [
      {
        id: "fhir_r4",
        label: "FHIR R4 server",
        summary: "Reads results.",
        fields: [
          {
            key: "client_id",
            label: "Client id",
            kind: "text",
            required: true,
            max: 200,
          },
        ],
      },
    ],
  });
/** The switch as the server sends it: with Measured Health's day. */
const SWITCH = () =>
  Response.json({ global: {}, hospitals: [], today: "2026-10-23" });
/** A hospital's AI model as core sends it (Plan 14). */
const POLICY = () =>
  Response.json({
    hospital_id: "h_north",
    cloud_provider: "anthropic",
    provider_code: "anthropic",
    agreement_ref: "DEMO-SYNTHETIC",
    monthly_token_budget: 2_000_000,
    own_model: false,
    updated_at: "2026-11-05T09:00:00Z",
    usage: { month: "2026-11", used: 10, reserved: 0 },
  });
/** A hospital's interactive consultations as core sends them (1.51.0). */
const INTERACTIVE = () => Response.json(sampleInteractive("h_north"));
/** "Paste your clinical notes" as core sends it (1.54.0). */
const NOTES_INPUT = () =>
  Response.json({ hospital_id: "h_north", enabled: true, available: true });
/** A hospital's EMR rule set as core sends it (1.20.0). */
const RULE_SET = () =>
  Response.json({
    hospital_id: "h_north",
    version: "0-synthetic",
    sha256: "ab".repeat(32),
    activated_at: "2026-11-05T09:00:00Z",
  });
const SIGNOFFS = {
  clinical: { by: "Dr. A. Musa", at: "2026-02-01", ref: "CS-014" },
  privacy: { by: "Ngozi Eke", at: "2026-02-02", ref: "PR-007" },
  legal: { by: "Bayo Adeyemi", at: "2026-02-02", ref: "LG-021" },
};
const ROWS: Row[] = [
  [
    "listHospitals",
    (c) => c.listHospitals({ status: "active", q: "north gate", cursor: "25" }),
    "GET",
    "/api/v1/platform/hospitals?status=active&q=north+gate&cursor=25",
    undefined,
    HOSPITALS,
  ],
  [
    "addHospital",
    (c) =>
      c.addHospital(
        {
          name: "A",
          short_code: "AB",
          country: "NG",
          time_zone: "Africa/Lagos",
          email_domains: ["a.example"],
          first_admin: { name: "B", email: "b@a.example" },
          ...CODE,
        },
        K,
      ),
    "POST",
    "/api/v1/platform/hospitals",
    {
      name: "A",
      short_code: "AB",
      country: "NG",
      time_zone: "Africa/Lagos",
      email_domains: ["a.example"],
      first_admin: { name: "B", email: "b@a.example" },
      ...CODE,
    },
    ADDED,
  ],
  [
    "getHospital",
    (c) => c.getHospital("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north",
    undefined,
    HOSPITAL,
  ],
  [
    "updateHospital",
    (c) => c.updateHospital("h_north", { name: "N", version: 3 }, K),
    "PATCH",
    "/api/v1/platform/hospitals/h_north",
    { name: "N", version: 3 },
  ],
  [
    "deactivate",
    (c) => c.deactivate("h_north", { reason: "other", note: "n", ...CODE }, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/deactivate",
    { reason: "other", note: "n", mfa_code: "123456" },
  ],
  [
    "reactivate",
    (c) =>
      c.reactivate("h_north", { reason: "r", backup_code: "AAAA-BBBB" }, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/reactivate",
    { reason: "r", backup_code: "AAAA-BBBB" },
  ],
  [
    "activate",
    (c) => c.activate("h_north", CODE, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/activate",
    { mfa_code: "123456" },
  ],
  [
    "requestRemoval",
    (c) => c.requestRemoval("h_north", { reason: "r", ...CODE }, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/removal",
    { reason: "r", mfa_code: "123456" },
  ],
  [
    "approveRemoval",
    (c) => c.approveRemoval("h_north", CODE, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/removal/approve",
    CODE,
  ],
  [
    "cancelRemoval",
    (c) => c.cancelRemoval("h_north", K),
    "POST",
    "/api/v1/platform/hospitals/h_north/removal/cancel",
    undefined,
  ],
  [
    "getSso",
    (c) => c.getSso("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north/sso",
    undefined,
  ],
  [
    "saveSso",
    (c) =>
      c.saveSso(
        "h_north",
        {
          enabled: true,
          sign_in_url: "https://s.example",
          client_id: "c",
          issuer: "https://s.example",
          allowed_domains: [],
          version: 1,
        },
        K,
      ),
    "PUT",
    "/api/v1/platform/hospitals/h_north/sso",
    {
      enabled: true,
      sign_in_url: "https://s.example",
      client_id: "c",
      issuer: "https://s.example",
      allowed_domains: [],
      version: 1,
    },
  ],
  [
    "testSso",
    (c) => c.testSso("h_north", K),
    "POST",
    "/api/v1/platform/hospitals/h_north/sso/test",
    undefined,
  ],
  [
    "getModelPolicy",
    (c) => c.getModelPolicy("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north/model-policy",
    undefined,
    POLICY,
  ],
  [
    "setModelPolicy",
    (c) =>
      c.setModelPolicy(
        "h_north",
        {
          cloud_provider: "anthropic",
          agreement_ref: "DEMO-SYNTHETIC",
          monthly_token_budget: 2_000_000,
          ...CODE,
        },
        K,
      ),
    "PUT",
    "/api/v1/platform/hospitals/h_north/model-policy",
    {
      cloud_provider: "anthropic",
      agreement_ref: "DEMO-SYNTHETIC",
      monthly_token_budget: 2_000_000,
      ...CODE,
    },
    POLICY,
  ],
  [
    "getInteractive",
    (c) => c.getInteractive("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north/interactive",
    undefined,
    INTERACTIVE,
  ],
  [
    "setInteractive",
    (c) =>
      c.setInteractive(
        "h_north",
        { position: "off", ceilings: { follow_ups: 3 } },
        K,
      ),
    "PUT",
    "/api/v1/platform/hospitals/h_north/interactive",
    { position: "off", ceilings: { follow_ups: 3 } },
    INTERACTIVE,
  ],
  [
    "getNotesInput",
    (c) => c.getNotesInput("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north/notes-input",
    undefined,
    NOTES_INPUT,
  ],
  [
    "setNotesInput",
    (c) => c.setNotesInput("h_north", { enabled: true, ...CODE }, K),
    "PUT",
    "/api/v1/platform/hospitals/h_north/notes-input",
    { enabled: true, ...CODE },
    NOTES_INPUT,
  ],
  [
    "getEmrRuleSet",
    (c) => c.getEmrRuleSet("h_north"),
    "GET",
    "/api/v1/platform/hospitals/h_north/emr-rule-set",
    undefined,
    RULE_SET,
  ],
  [
    "setEmrRuleSet",
    (c) =>
      c.setEmrRuleSet("h_north", { version: null, sha256: null, ...CODE }, K),
    "PUT",
    "/api/v1/platform/hospitals/h_north/emr-rule-set",
    { version: null, sha256: null, ...CODE },
    () =>
      Response.json({
        hospital_id: "h_north",
        version: null,
        sha256: null,
        activated_at: "2026-11-05T09:00:00Z",
      }),
  ],
  [
    "inviteAdmin",
    (c) => c.inviteAdmin("h_north", { name: "B", email: "b@a.example" }, K),
    "POST",
    "/api/v1/platform/hospitals/h_north/invites",
    { name: "B", email: "b@a.example" },
  ],
  [
    "resendInvite",
    (c) => c.resendInvite("h_north", "inv_1", K),
    "POST",
    "/api/v1/platform/hospitals/h_north/invites/inv_1/resend",
    undefined,
  ],
  [
    "listTeam",
    (c) => c.listTeam(),
    "GET",
    "/api/v1/platform/team",
    undefined,
    TEAM,
  ],
  [
    "inviteTeam",
    (c) =>
      c.inviteTeam(
        { name: "S", email: "s@m.example", role: "auditor", ...CODE },
        K,
      ),
    "POST",
    "/api/v1/platform/team/invites",
    { name: "S", email: "s@m.example", role: "auditor", mfa_code: "123456" },
    MEMBER,
  ],
  [
    "changeRole",
    (c) =>
      c.changeRole("tm_amara", { role: "auditor", version: 2, ...CODE }, K),
    "PATCH",
    "/api/v1/platform/team/tm_amara",
    { role: "auditor", version: 2, mfa_code: "123456" },
    MEMBER,
  ],
  [
    "removeMember",
    (c) => c.removeMember("tm_amara", CODE, K),
    "DELETE",
    "/api/v1/platform/team/tm_amara",
    CODE,
  ],
  [
    "listActivity",
    (c) => c.listActivity({ hospital: "h_north", cursor: "50" }),
    "GET",
    "/api/v1/platform/activity?hospital=h_north&cursor=50",
    undefined,
    ACTIVITY,
  ],
  [
    "getAnalytics",
    (c) => c.getAnalytics("quarter"),
    "GET",
    "/api/v1/platform/analytics?period=quarter",
    undefined,
  ],
  [
    "getChangeSeries",
    (c) => c.getChangeSeries("chg_ngh_1", "week"),
    "GET",
    "/api/v1/platform/analytics/changes/chg_ngh_1/series?period=week",
    undefined,
  ],
  [
    "getHospitalSeries",
    (c) => c.getHospitalSeries("h_north", "needs_review_share", "month"),
    "GET",
    "/api/v1/platform/analytics/hospitals/h_north/series?measure=needs_review_share&period=month",
    undefined,
  ],
  [
    "getGuardrailPeriods",
    (c) => c.getGuardrailPeriods("month"),
    "GET",
    "/api/v1/platform/guardrails/periods?period=month",
    undefined,
    GUARDRAILS,
  ],
  [
    "followUp",
    (c) => c.followUp("chg_ngh_1", { note: "Called.", version: 3 }, K),
    "PUT",
    "/api/v1/platform/analytics/changes/chg_ngh_1/follow-up",
    { note: "Called.", version: 3 },
  ],
  [
    "undoFollowUp",
    (c) => c.undoFollowUp("chg_ngh_1", { version: 4 }, K),
    "DELETE",
    "/api/v1/platform/analytics/changes/chg_ngh_1/follow-up",
    { version: 4 },
  ],
  [
    "listNotifications",
    (c) => c.listNotifications(),
    "GET",
    "/api/v1/platform/notifications",
    undefined,
  ],
  [
    "markSeen",
    (c) => c.markSeen({ ids: ["ntf_chg_ngh_1"] }, K),
    "POST",
    "/api/v1/platform/notifications/seen",
    { ids: ["ntf_chg_ngh_1"] },
  ],
  [
    "getEmailPref",
    (c) => c.getEmailPref(),
    "GET",
    "/api/v1/platform/me/analytics-email",
    undefined,
    PREF,
  ],
  [
    "setEmailPref",
    (c) => c.setEmailPref({ mode: "critical", version: 2 }, K),
    "PUT",
    "/api/v1/platform/me/analytics-email",
    { mode: "critical", version: 2 },
    PREF,
  ],
  [
    "listAudit",
    (c) =>
      c.listAudit(
        {
          hospital: "h_1",
          type: ["staff", "export"],
          flagged: true,
          from: "2026-10-01T00:00:00.000Z",
        },
        "c1",
      ),
    "GET",
    "/api/v1/platform/audit?hospital=h_1&type=staff%2Cexport&flagged=true&from=2026-10-01T00%3A00%3A00.000Z&limit=50&cursor=c1",
    undefined,
  ],
  [
    "getAuditEvent",
    (c) => c.getAuditEvent("ev_1"),
    "GET",
    "/api/v1/platform/audit/ev_1",
    undefined,
  ],
  [
    "getAuditPatients",
    (c) => c.getAuditPatients("ev_1"),
    "GET",
    "/api/v1/platform/audit/ev_1/patients",
    undefined,
  ],
  [
    "searchAuditPeople",
    (c) => c.searchAuditPeople("ada"),
    "GET",
    "/api/v1/platform/audit/people?q=ada",
    undefined,
  ],
  [
    "listAuditHospitals",
    (c) => c.listAuditHospitals(),
    "GET",
    "/api/v1/platform/audit/hospitals",
    undefined,
  ],
  [
    "reportUndisplayable",
    (c) => c.reportUndisplayable(["ev_1"], K),
    "POST",
    "/api/v1/platform/audit/undisplayable",
    { ids: ["ev_1"] },
  ],
  [
    "listNamedAccess",
    (c) => c.listNamedAccess({ clearance: "cl_1" }, "c2"),
    "GET",
    "/api/v1/platform/audit/named-access?clearance=cl_1&cursor=c2",
    undefined,
  ],
  [
    "createExport",
    (c) =>
      c.createExport(
        { kind: "events", filters: {}, reason: "internal_review", ...CODE },
        K,
      ),
    "POST",
    "/api/v1/platform/audit/exports",
    {
      kind: "events",
      filters: {},
      reason: "internal_review",
      mfa_code: "123456",
    },
  ],
  [
    "getHealth",
    (c) => c.getHealth(),
    "GET",
    "/api/v1/platform/health",
    undefined,
  ],
  [
    "listJobs",
    (c) =>
      c.listJobs({
        status: "all",
        type: "ingest_document",
        hospital: "h_northgate",
        kind: "unreadable",
        cursor: "50",
      }),
    "GET",
    "/api/v1/platform/jobs?status=all&type=ingest_document&hospital=h_northgate&kind=unreadable&cursor=50",
    undefined,
  ],
  [
    "retryJobs",
    (c) => c.retryJobs({ ids: ["job_a", "job_b"] }, K),
    "POST",
    "/api/v1/platform/jobs/retry",
    { ids: ["job_a", "job_b"] },
  ],
  [
    "cancelJobs",
    (c) =>
      c.cancelJobs(
        { ids: ["job_a"], reason: "other", note: "Done by hand.", ...CODE },
        K,
      ),
    "POST",
    "/api/v1/platform/jobs/cancel",
    {
      ids: ["job_a"],
      reason: "other",
      note: "Done by hand.",
      mfa_code: "123456",
    },
  ],
  [
    "downloadExport",
    (c) => c.downloadExport("ex_1"),
    "GET",
    "/api/v1/platform/audit/exports/ex_1/file",
    undefined,
    csv,
  ],
  [
    "listExports",
    (c) => c.listExports("c3"),
    "GET",
    "/api/v1/platform/audit/exports?cursor=c3",
    undefined,
  ],
  [
    "startCheck",
    (c) => c.startCheck(K),
    "POST",
    "/api/v1/platform/audit/verify",
    undefined,
  ],
  [
    "getIntegrityStatus",
    (c) => c.getIntegrityStatus(),
    "GET",
    "/api/v1/platform/audit/verify/status",
    undefined,
  ],
  [
    "listRuns",
    (c) => c.listRuns(),
    "GET",
    "/api/v1/platform/audit/verify/runs",
    undefined,
  ],
  [
    "getRun",
    (c) => c.getRun("run_1"),
    "GET",
    "/api/v1/platform/audit/verify/runs/run_1",
    undefined,
  ],
  [
    "addOutcome",
    (c) => c.addOutcome("run_1", { note: "Looked into it", version: 2 }, K),
    "POST",
    "/api/v1/platform/audit/verify/runs/run_1/outcome",
    { note: "Looked into it", version: 2 },
  ],
  [
    "listHolds",
    (c) =>
      c.listHolds({
        status: "lifted",
        hospital: "h_north",
        q: "LH-2026",
        cursor: "50",
      }),
    "GET",
    "/api/v1/platform/legal-holds?status=lifted&hospital=h_north&q=LH-2026&cursor=50",
    undefined,
    HOLDS,
  ],
  [
    "placeHold",
    (c) =>
      c.placeHold(
        {
          hospital_id: "h_north",
          reason: "court_case",
          reference: "LH-2026-0042",
          review_on: "2027-04-22",
          ...CODE,
        },
        K,
      ),
    "POST",
    "/api/v1/platform/legal-holds",
    {
      hospital_id: "h_north",
      reason: "court_case",
      reference: "LH-2026-0042",
      review_on: "2027-04-22",
      mfa_code: "123456",
    },
    HOLD,
  ],
  [
    "getHold",
    (c) => c.getHold("hold_hv"),
    "GET",
    "/api/v1/platform/legal-holds/hold_hv",
    undefined,
    HOLD,
  ],
  [
    "editHold",
    (c) => c.editHold("hold_hv", { review_on: "2027-06-01", version: 2 }, K),
    "PATCH",
    "/api/v1/platform/legal-holds/hold_hv",
    { review_on: "2027-06-01", version: 2 },
    HOLD,
  ],
  [
    "requestLift",
    (c) =>
      c.requestLift(
        "hold_hv",
        { reason: "case_closed", authority: "CT-2026-0091", ...CODE },
        K,
      ),
    "POST",
    "/api/v1/platform/legal-holds/hold_hv/lift",
    { reason: "case_closed", authority: "CT-2026-0091", mfa_code: "123456" },
    HOLD,
  ],
  [
    "approveLift",
    (c) => c.approveLift("hold_hv", { version: 3, ...CODE }, K),
    "POST",
    "/api/v1/platform/legal-holds/hold_hv/lift/approve",
    { version: 3, mfa_code: "123456" },
    HOLD,
  ],
  [
    "cancelLift",
    (c) => c.cancelLift("hold_hv", { version: 3 }, K),
    "POST",
    "/api/v1/platform/legal-holds/hold_hv/lift/cancel",
    { version: 3 },
    HOLD,
  ],
  [
    "undoLift",
    (c) => c.undoLift("hold_hv", { version: 4, backup_code: "AAAA-BBBB" }, K),
    "POST",
    "/api/v1/platform/legal-holds/hold_hv/lift/undo",
    { version: 4, backup_code: "AAAA-BBBB" },
    HOLD,
  ],
  [
    "getSettings",
    (c) => c.getSettings(),
    "GET",
    "/api/v1/platform/settings",
    undefined,
  ],
  [
    "previewRetention",
    (c) => c.previewRetention("pending_corrections", 90),
    "GET",
    "/api/v1/platform/settings/retention/pending_corrections/preview?days=90",
    undefined,
  ],
  [
    "setRetention",
    (c) =>
      c.setRetention(
        "records",
        { days: 1095, reason: "Agreed", version: 2, ...CODE },
        K,
      ),
    "PUT",
    "/api/v1/platform/settings/retention/records",
    { days: 1095, reason: "Agreed", version: 2, mfa_code: "123456" },
  ],
  [
    "setCleanUpPaused",
    (c) =>
      c.setCleanUpPaused(
        { paused: true, reason: "Audit", version: 1, ...CODE },
        K,
      ),
    "PUT",
    "/api/v1/platform/settings/retention-pause",
    { paused: true, reason: "Audit", version: 1, mfa_code: "123456" },
  ],
  [
    "setTriage",
    (c) =>
      c.setTriage(
        {
          enabled: true,
          reason: "Ready",
          clinical_signoff: "Dr Eze, ref CS-12",
          version: 1,
          ...CODE,
        },
        K,
      ),
    "PUT",
    "/api/v1/platform/settings/triage",
    {
      enabled: true,
      reason: "Ready",
      clinical_signoff: "Dr Eze, ref CS-12",
      version: 1,
      mfa_code: "123456",
    },
  ],
  [
    "approveRequest",
    (c) => c.approveRequest("req_1", { version: 3, ...CODE }, K),
    "POST",
    "/api/v1/platform/settings/requests/req_1/approve",
    { version: 3, mfa_code: "123456" },
  ],
  [
    "cancelRequest",
    (c) => c.cancelRequest("req_1", { version: 3 }, K),
    "POST",
    "/api/v1/platform/settings/requests/req_1/cancel",
    { version: 3 },
  ],
  [
    "resetFeedbackBuffer",
    (c) => c.resetFeedbackBuffer({ reason: "Training data", ...CODE }, K),
    "POST",
    "/api/v1/platform/settings/feedback-buffer/reset",
    { reason: "Training data", mfa_code: "123456" },
  ],
  [
    "listConnectorTypes",
    (c) => c.listConnectorTypes(),
    "GET",
    "/api/v1/platform/emr/connector-types",
    undefined,
    TYPES,
  ],
  [
    "listConnections",
    (c) => c.listConnections({ hospital: "h_pilot", state: "off" }),
    "GET",
    "/api/v1/platform/emr/connections?hospital=h_pilot&state=off",
    undefined,
    CONNECTIONS,
  ],
  [
    "getConnection",
    (c) => c.getConnection("emr_hv1"),
    "GET",
    "/api/v1/platform/emr/connections/emr_hv1",
    undefined,
    CONNECTION,
  ],
  [
    "addConnection",
    (c) =>
      c.addConnection(
        "h_westfield",
        {
          type: "fhir_r4",
          source_label: "Main record",
          base_url: "https://records.westfield.example/fhir",
          settings: { client_id: "a" },
          credentials: { private_key: "k" },
          ...CODE,
        },
        K,
      ),
    "POST",
    "/api/v1/platform/hospitals/h_westfield/emr/connections",
    {
      type: "fhir_r4",
      source_label: "Main record",
      base_url: "https://records.westfield.example/fhir",
      settings: { client_id: "a" },
      credentials: { private_key: "k" },
      mfa_code: "123456",
    },
    CONNECTION,
  ],
  [
    "updateConnection",
    (c) =>
      c.updateConnection(
        "emr_hv1",
        { source_label: "Main", version: 2, ...CODE },
        K,
      ),
    "PATCH",
    "/api/v1/platform/emr/connections/emr_hv1",
    { source_label: "Main", version: 2, mfa_code: "123456" },
    CONNECTION,
  ],
  [
    "setConnectionEnabled",
    (c) =>
      c.setConnectionEnabled(
        "emr_hv1",
        { enabled: false, version: 2, backup_code: "AAAA-BBBB" },
        K,
      ),
    "PUT",
    "/api/v1/platform/emr/connections/emr_hv1/enabled",
    { enabled: false, version: 2, backup_code: "AAAA-BBBB" },
    CONNECTION,
  ],
  [
    "testConnection",
    (c) => c.testConnection("emr_hv1", K),
    "POST",
    "/api/v1/platform/emr/connections/emr_hv1/test",
    undefined,
    CONNECTION,
  ],
  [
    "listClearances",
    (c) =>
      c.listClearances({
        status: "waiting",
        hospital: "h_pilot",
        covers: "me",
        cursor: "50",
      }),
    "GET",
    "/api/v1/platform/clearances?status=waiting&hospital=h_pilot&covers=me&cursor=50",
    undefined,
    LETTERS,
  ],
  [
    "getClearance",
    (c) => c.getClearance("cl_wait"),
    "GET",
    "/api/v1/platform/clearances/cl_wait",
    undefined,
    LETTER,
  ],
  [
    "getClearancePage",
    (c) => c.getClearancePage("cl_wait", 2),
    "GET",
    "/api/v1/platform/clearances/cl_wait/pages/2",
    undefined,
    png,
  ],
  [
    "verifyClearance",
    (c) => c.verifyClearance("cl_wait", { version: 2, ...CODE }, K),
    "POST",
    "/api/v1/platform/clearances/cl_wait/verify",
    { version: 2, mfa_code: "123456" },
    LETTER,
  ],
  [
    "rejectClearance",
    (c) =>
      c.rejectClearance(
        "cl_wait",
        { reason: "other", note: "No signature", version: 2, ...CODE },
        K,
      ),
    "POST",
    "/api/v1/platform/clearances/cl_wait/reject",
    { reason: "other", note: "No signature", version: 2, mfa_code: "123456" },
    LETTER,
  ],
  [
    "revokeClearance",
    (c) =>
      c.revokeClearance(
        "cl_act",
        { reason: "security_concern", version: 3, backup_code: "4F7K-92QX" },
        K,
      ),
    "POST",
    "/api/v1/platform/clearances/cl_act/revoke",
    { reason: "security_concern", version: 3, backup_code: "4F7K-92QX" },
    LETTER,
  ],
  [
    "getNamedAccess",
    (c) => c.getNamedAccess(),
    "GET",
    "/api/v1/platform/named-access",
    undefined,
    SWITCH,
  ],
  [
    "requestNamedAccess",
    (c) =>
      c.requestNamedAccess(
        {
          hospital: "h_riverside",
          position: "letters_only",
          signoffs: SIGNOFFS,
          version: 1,
          ...CODE,
        },
        K,
      ),
    "POST",
    "/api/v1/platform/named-access/requests",
    {
      hospital: "h_riverside",
      position: "letters_only",
      signoffs: SIGNOFFS,
      version: 1,
      mfa_code: "123456",
    },
    SWITCH,
  ],
  [
    "approveNamedAccess",
    (c) => c.approveNamedAccess("req_1", { version: 2, ...CODE }, K),
    "POST",
    "/api/v1/platform/named-access/requests/req_1/approve",
    { version: 2, mfa_code: "123456" },
    SWITCH,
  ],
  [
    "cancelNamedAccess",
    (c) => c.cancelNamedAccess("req_1", { version: 2 }, K),
    "POST",
    "/api/v1/platform/named-access/requests/req_1/cancel",
    { version: 2 },
    SWITCH,
  ],
  [
    "lowerNamedAccess",
    (c) =>
      c.lowerNamedAccess(
        {
          hospital: null,
          position: "off",
          reason: "A complaint",
          version: 4,
          ...CODE,
        },
        K,
      ),
    "POST",
    "/api/v1/platform/named-access/lower",
    {
      hospital: null,
      position: "off",
      reason: "A complaint",
      version: 4,
      mfa_code: "123456",
    },
    SWITCH,
  ],
  [
    "getAnalysisStatus",
    (c) => c.getAnalysisStatus(),
    "GET",
    "/api/v1/platform/analysis/status",
    undefined,
  ],
  [
    "getAnalysisFilters",
    (c) => c.getAnalysisFilters("hospital", "h_pilot"),
    "GET",
    "/api/v1/platform/analysis/filters?scope=hospital&hospital=h_pilot",
    undefined,
  ],
  [
    "getAnalysisView",
    (c) => c.getAnalysisView("co-occurring", ANALYSIS_Q),
    "GET",
    "/api/v1/platform/analysis/co-occurring?scope=hospital&hospital=h_pilot&period=6m&condition=e11&sex=female",
    undefined,
  ],
  [
    "recordDownload",
    (c) => c.recordDownload({ view: "quality", query: ANALYSIS_Q }, K),
    "POST",
    "/api/v1/platform/analysis/downloads",
    { view: "quality", query: ANALYSIS_Q },
  ],
  [
    "listAnalysisAccess",
    (c) =>
      c.listAnalysisAccess({
        hospital: "h_pilot",
        kind: "download",
        cursor: "50",
      }),
    "GET",
    "/api/v1/platform/audit/analysis-access?hospital=h_pilot&kind=download&cursor=50",
    undefined,
  ],
  [
    "exportAnalysisAccess",
    (c) => c.exportAnalysisAccess({ hospital: "h_pilot", kind: "visit" }),
    "GET",
    "/api/v1/platform/audit/analysis-access/export?hospital=h_pilot&kind=visit",
    undefined,
    csv,
  ],
];

describe("live platform client", () => {
  it("covers every method of the contract", () => {
    const methods = Object.keys(client()).sort();
    expect(ROWS.map((r) => r[0]).sort()).toEqual(methods);
  });

  it.each(ROWS)(
    "each method calls the right method and path with an Idempotency-Key: %s",
    async (_name, run, method, path, body, file) => {
      if (file) reply(file);
      await run(client());
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = call();
      expect(url).toBe(path);
      expect(init).toMatchObject({
        method,
        credentials: "same-origin",
        cache: "no-store",
      });
      const headers = init.headers as Record<string, string>;
      if (method === "GET") {
        expect(headers["Idempotency-Key"]).toBeUndefined();
        expect(init.body).toBeUndefined();
      } else expect(headers["Idempotency-Key"]).toBe("key-1");
      expect(
        init.body === undefined ? undefined : JSON.parse(String(init.body)),
      ).toEqual(body);
    },
  );

  it("the live client uses the paths and an Idempotency-Key", async () => {
    fetchImpl.mockImplementation(async (u) =>
      String(u).includes("analytics-email")
        ? Response.json({ mode: "off", version: 1 })
        : Response.json({ items: [], unseen: 0 }),
    );
    await client().listNotifications();
    await client().markSeen({}, { idempotencyKey: "seen-1" });
    await client().getEmailPref();
    await client().setEmailPref(
      { mode: "critical_and_digest", version: 1 },
      { idempotencyKey: "pref-1" },
    );
    const sent = fetchImpl.mock.calls.map(([url, init]) => [
      url,
      init?.method,
      (init?.headers as Record<string, string>)["Idempotency-Key"],
      init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    ]);
    // Only the poll is marked as background.
    expect(
      fetchImpl.mock.calls.map(
        ([, init]) =>
          (init?.headers as Record<string, string>)["X-MHAI-Background"],
      ),
    ).toEqual(["1", undefined, undefined, undefined]);
    expect(sent).toEqual([
      ["/api/v1/platform/notifications", "GET", undefined, undefined],
      ["/api/v1/platform/notifications/seen", "POST", "seen-1", {}],
      ["/api/v1/platform/me/analytics-email", "GET", undefined, undefined],
      [
        "/api/v1/platform/me/analytics-email",
        "PUT",
        "pref-1",
        { mode: "critical_and_digest", version: 1 },
      ],
    ]);
  });

  it("reads core's admin replies strictly (1.25.0, 1.26.0): its shape passes, anything else is 502", async () => {
    const cases: [
      (c: PlatformClient) => Promise<unknown>,
      unknown,
      unknown[],
    ][] = [
      [
        (c) => c.listHospitals({}),
        { hospitals: [coreSummary()], next_cursor: null },
        [
          {
            hospitals: [coreSummary({ sso_enabled: true })],
            next_cursor: null,
          },
          { hospitals: [coreSummary({ extra: 1 })], next_cursor: null },
        ],
      ],
      [
        (c) => c.getHospital(U1),
        coreHospital(),
        [
          // Core sends a code, upper-case, never a name.
          coreHospital({ country: "Nigeria" }),
          coreHospital({ country: "ng" }),
          coreHospital({ email_domains: [1] }),
          coreHospital({
            email_domains: Array.from(
              { length: 21 },
              (_, i) => `d${i}.example`,
            ),
          }),
          coreHospital({
            first_admin: { ...CORE_INVITE, status: "revoked" },
          }),
          coreHospital({ first_admin: { ...CORE_INVITE, token: "x" } }),
          coreHospital({ removal: { status: "requested" } }),
          coreHospital({
            legal_holds: [
              {
                id: U2,
                scope: { from: "2025-01-01", to: null },
                reference: "LH-2026-0042",
                status: "active",
                review_on: "2027-05-01",
              },
            ],
          }),
        ],
      ],
      [
        (c) => c.listTeam(),
        { members: [coreMember()] },
        [
          { members: [coreMember({ role: "owner" })] },
          { members: [coreMember({ password: "x" })] },
        ],
      ],
      [
        (c) => c.listActivity({}),
        { events: [coreEvent({ action: "a_new_action" })], next_cursor: null },
        [
          // Only actions a person took: never a null actor.
          { events: [coreEvent({ actor: null })], next_cursor: null },
          { events: [coreEvent({ reason: "same_side" })], next_cursor: null },
        ],
      ],
      [
        (c) => c.listHolds({}),
        { holds: [coreHold()], next_cursor: null },
        [
          { holds: [coreHold({ note: "Call first" })], next_cursor: null },
          { holds: [coreHold({ asked_by: "Dr Obi" })], next_cursor: null },
          {
            holds: [coreHold({ scope: { from: "2025-01-01", to: null } })],
            next_cursor: null,
          },
          {
            holds: [coreHold({ reference: "HC/2026/0412" })],
            next_cursor: null,
          },
        ],
      ],
      [
        (c) => c.getHold(U2),
        coreHoldDetail({ reason: null, status: "active", lift: null }),
        [
          coreHoldDetail({
            lift: { ...coreHold().lift, records_due: 120 },
          }),
          coreHoldDetail({
            lift: { ...coreHold().lift, authority: "Counsel's letter" },
          }),
          coreHoldDetail({
            history: [
              {
                at: "2026-11-01T09:00:00Z",
                actor: { id: U1, name: "A" },
                action: "released",
                detail: null,
              },
            ],
          }),
        ],
      ],
      [
        // One added in the app: its country, domains and first admin.
        (c) => c.getHospital(U1),
        coreAdded(),
        [coreHospital({ ...coreAdded(), country: "Nigeria" })],
      ],
      [
        // A deactivated one (core 1.40.0): who, when, why, and a note or null.
        (c) => c.getHospital(U1),
        coreHospital({
          status: "deactivated",
          deactivation: CORE_DEACTIVATION,
        }),
        [
          coreHospital({
            deactivation: { ...CORE_DEACTIVATION, reason: "bored" },
          }),
          coreHospital({
            deactivation: { ...CORE_DEACTIVATION, note: "x".repeat(501) },
          }),
          coreHospital({
            deactivation: { ...CORE_DEACTIVATION, by: { id: U2 } },
          }),
          coreHospital({ deactivation: { ...CORE_DEACTIVATION, extra: 1 } }),
          coreHospital({ deactivation: { ...CORE_DEACTIVATION, at: "today" } }),
        ],
      ],
      [
        // Adding one replies with the hospital, read the same strict way.
        (c) =>
          c.addHospital(
            {
              name: "Synthetic North Hospital",
              short_code: "SNH",
              country: "ng",
              time_zone: "Africa/Lagos",
              email_domains: ["north.example"],
              first_admin: {
                name: "Synthetic First Admin",
                email: "first.admin@north.example",
              },
              ...CODE,
            },
            K,
          ),
        coreAdded(),
        [{ ...coreAdded(), first_admin: { ...CORE_INVITE, link: "x" } }],
      ],
      [
        (c) => c.getEmailPref(),
        { mode: "critical", version: 3 },
        [{ mode: "weekly", version: 3 }, { mode: "off" }],
      ],
    ];
    for (const [run, good, bads] of cases) {
      reply(() => Response.json(good));
      await expect(run(client())).resolves.toEqual(good);
      for (const bad of bads) {
        reply(() => Response.json(bad));
        await expect(run(client())).rejects.toMatchObject({
          status: 502,
          code: "bad_gateway",
        });
      }
    }
  });

  it("only getHealth({background: true}) is marked as background", async () => {
    await client().getHealth();
    await client().getHealth({ background: false });
    await client().getHealth({ background: true });
    await client().listJobs({});
    await client().retryJobs({ ids: ["job_a"] }, K);
    await client().cancelJobs(
      { ids: ["job_a"], reason: "cant_succeed", ...CODE },
      K,
    );
    expect(
      fetchImpl.mock.calls.map(
        ([, init]) =>
          (init?.headers as Record<string, string>)["X-MHAI-Background"],
      ),
    ).toEqual([undefined, undefined, "1", undefined, undefined, undefined]);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/api/v1/platform/health",
      "/api/v1/platform/health",
      "/api/v1/platform/health",
      "/api/v1/platform/jobs",
      "/api/v1/platform/jobs/retry",
      "/api/v1/platform/jobs/cancel",
    ]);
  });

  it("reads record connections strictly: core's shape passes, anything else is 502", async () => {
    reply(CONNECTION);
    expect(await client().getConnection("emr_hv1")).toEqual(coreConnection());
    for (const bad of [
      coreConnection({ extra: "x" }),
      coreConnection({ private_cidrs: undefined }),
      coreConnection({ credentials: [{ key: "private_key", value: "s" }] }),
      coreConnection({
        last_test: { at: "2026-11-14T03:00:00Z", ok: false, code: "boom" },
      }),
    ]) {
      reply(() => Response.json(bad));
      await expect(client().getConnection("emr_hv1")).rejects.toMatchObject({
        status: 502,
        code: "bad_gateway",
      });
    }
  });

  it("the connections list sends hospital and state, and leaves out unset ones", async () => {
    fetchImpl.mockImplementation(async (u) =>
      /connections\/[^?]/.test(String(u)) ? CONNECTION() : CONNECTIONS(),
    );
    await client().listConnections({});
    await client().listConnections({ state: "not_connected" });
    await client().listConnections({ hospital: "h_a b", state: "all" });
    await client().getConnection("emr/../x");
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/api/v1/platform/emr/connections",
      "/api/v1/platform/emr/connections?state=not_connected",
      "/api/v1/platform/emr/connections?hospital=h_a+b&state=all",
      "/api/v1/platform/emr/connections/emr%2F..%2Fx",
    ]);
  });

  it("removeMember sends DELETE with the code in the body", async () => {
    reply(() => new Response(null, { status: 204 }));
    await expect(
      client().removeMember("tm_kemi", { backup_code: "4F7K-92QX" }, K),
    ).resolves.toBeUndefined();
    const [url, init] = call();
    expect(url).toBe("/api/v1/platform/team/tm_kemi");
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(String(init.body))).toEqual({ backup_code: "4F7K-92QX" });
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
  });

  it("leaves out unset filters and escapes ids", async () => {
    await client()
      .listHospitals({})
      .catch(() => {});
    await client()
      .listActivity({})
      .catch(() => {});
    await client()
      .getHospital("a b/c")
      .catch(() => {});
    await client().getChangeSeries("a/b", "month");
    await client().followUp("a/b", { version: 1 }, K);
    await client()
      .listHolds({})
      .catch(() => {});
    await client()
      .approveLift("a/b", { version: 1, ...CODE }, K)
      .catch(() => {});
    await client().approveRequest("a/b", { version: 1, ...CODE }, K);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
      "/api/v1/platform/hospitals",
      "/api/v1/platform/activity",
      "/api/v1/platform/hospitals/a%20b%2Fc",
      "/api/v1/platform/analytics/changes/a%2Fb/series?period=month",
      "/api/v1/platform/analytics/changes/a%2Fb/follow-up",
      "/api/v1/platform/legal-holds",
      "/api/v1/platform/legal-holds/a%2Fb/lift/approve",
      "/api/v1/platform/settings/requests/a%2Fb/approve",
    ]);
  });

  it("turns refusals into ApiError, blocked removals into BlockedError, 401 into sign-out", async () => {
    reply(() => Response.json({ code: "conflict" }, { status: 409 }));
    const e1 = await client()
      .getHospital("h_1")
      .catch((e) => e);
    expect(e1).toBeInstanceOf(ApiError);
    expect(e1).toMatchObject({ status: 409, code: "conflict" });

    reply(() =>
      Response.json(
        { code: "blocked", blocking: ["legal_hold"] },
        { status: 409 },
      ),
    );
    const e2 = await client()
      .approveRemoval("h_1", CODE, K)
      .catch((e) => e);
    expect(e2).toBeInstanceOf(BlockedError);
    expect(e2).toMatchObject({
      status: 409,
      code: "blocked",
      blocking: ["legal_hold"],
    });

    reply(() => new Response(null, { status: 401 }));
    await expect(client().listTeam()).rejects.toMatchObject({
      status: 401,
      code: "session_expired",
    });
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  describe("the audit log", () => {
    it("listAudit sends type as a comma list, flagged only when true, and limit=50", async () => {
      await client().listAudit({ type: ["sign_in", "staff"], flagged: true });
      await client().listAudit({ flagged: false, type: [] });
      expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
        "/api/v1/platform/audit?type=sign_in%2Cstaff&flagged=true&limit=50",
        "/api/v1/platform/audit?limit=50",
      ]);
    });

    it("writes carry an Idempotency-Key", async () => {
      await client().reportUndisplayable(["ev_1"], { idempotencyKey: "k-1" });
      await client().startCheck({ idempotencyKey: "k-2" });
      await client().createExport(
        { kind: "events", filters: {}, reason: "other", ...CODE },
        { idempotencyKey: "k-3" },
      );
      await client().addOutcome(
        "run_1",
        { note: "n", version: 1 },
        { idempotencyKey: "k-4" },
      );
      const keys = fetchImpl.mock.calls.map(
        ([, init]) =>
          (init?.headers as Record<string, string>)["Idempotency-Key"],
      );
      expect(keys).toEqual(["k-1", "k-2", "k-3", "k-4"]);
    });

    it("the integrity status and a run are background reads, the rest are not", async () => {
      const c = client();
      await c.getIntegrityStatus();
      await c.getRun("run_1");
      await c.listRuns();
      await c.listAudit({});
      expect(
        fetchImpl.mock.calls.map(
          ([, init]) =>
            (init?.headers as Record<string, string>)["X-MHAI-Background"],
        ),
      ).toEqual(["1", "1", undefined, undefined]);
    });

    it("too_many_rows becomes TooManyRowsError with rows", async () => {
      reply(() =>
        Response.json({ code: "too_many_rows", rows: 62310 }, { status: 422 }),
      );
      const e = await client()
        .createExport(
          { kind: "events", filters: {}, reason: "other", ...CODE },
          K,
        )
        .catch((x) => x);
      expect(e).toBeInstanceOf(TooManyRowsError);
      expect(e).toMatchObject({
        status: 422,
        code: "too_many_rows",
        rows: 62310,
      });
      // Without a whole, non-negative rows it is an ordinary refusal.
      reply(() =>
        Response.json({ code: "too_many_rows", rows: -5 }, { status: 422 }),
      );
      const plain = await client()
        .listAudit({})
        .catch((x) => x);
      expect(plain).not.toBeInstanceOf(TooManyRowsError);
      expect(plain).toMatchObject({ status: 422, code: "too_many_rows" });
    });

    it("downloadExport returns the blob, and a 410 throws ApiError gone", async () => {
      reply(
        () =>
          new Response("a,b\n", { headers: { "Content-Type": "text/csv" } }),
      );
      const blob = await client().downloadExport("ex_1");
      expect(await blob.text()).toBe("a,b\n");
      const [url, init] = call();
      expect(url).toBe("/api/v1/platform/audit/exports/ex_1/file");
      expect(init).toMatchObject({
        credentials: "same-origin",
        cache: "no-store",
      });
      expect((init.headers as Record<string, string>).Accept).toBe(
        "text/csv, application/zip",
      );

      reply(() => Response.json({ code: "gone" }, { status: 410 }));
      const e = await client()
        .downloadExport("ex_1")
        .catch((x) => x);
      expect(e).toBeInstanceOf(ApiError);
      expect(e).toMatchObject({ status: 410, code: "gone" });

      reply(() => new Response(null, { status: 401 }));
      await expect(client().downloadExport("ex_1")).rejects.toMatchObject({
        status: 401,
      });
      expect(unauthorized).toHaveBeenCalledTimes(1);
    });
  });

  describe("guardrail statistics (F20)", () => {
    it("reads the latest period strictly", async () => {
      reply(GUARDRAILS);
      const g = await client().getGuardrailPeriods("month");
      expect(g.from).toBe("2026-10-01T00:00:00.000Z");
    });

    it.each([
      [
        "another period kind",
        (g: Record<string, unknown>) => void (g.period = "week"),
      ],
      ["an extra key", (g: Record<string, unknown>) => void (g.raw = 1)],
      [
        "a rolling window",
        (g: Record<string, unknown>) =>
          void (g.to = "2026-10-30T00:00:00.000Z"),
      ],
      [
        "a shown 3",
        (g: Record<string, unknown>) =>
          void ((g.all as Record<string, unknown>).degraded = {
            value: 3,
            suppressed: false,
          }),
      ],
      [
        "a hidden value with its number",
        (g: Record<string, unknown>) =>
          void ((g.all as Record<string, unknown>).answers = {
            value: 900,
            suppressed: true,
          }),
      ],
    ])("refuses %s", async (_name, spoil) => {
      const g = guardrails() as unknown as Record<string, unknown>;
      spoil(g);
      reply(() => Response.json(g));
      await expect(client().getGuardrailPeriods("month")).rejects.toMatchObject(
        { status: 502, code: "bad_gateway" },
      );
    });
  });

  describe("the AI model", () => {
    it("a reply the contract doesn't allow is refused, read or written", async () => {
      reply(() =>
        Response.json({
          hospital_id: "h_north",
          cloud_provider: "somebody-else",
          provider_code: "somebody-else",
          agreement_ref: "DEMO-SYNTHETIC",
          monthly_token_budget: 2_000_000,
          updated_at: null,
          usage: { month: "2026-11", used: 0, reserved: 0 },
        }),
      );
      await expect(client().getModelPolicy("h_north")).rejects.toMatchObject({
        status: 502,
        code: "bad_gateway",
      });
      await expect(
        client().setModelPolicy(
          "h_north",
          {
            cloud_provider: null,
            agreement_ref: null,
            monthly_token_budget: 5,
            ...CODE,
          },
          K,
        ),
      ).rejects.toMatchObject({ status: 502, code: "bad_gateway" });
    });

    it("a reply for another hospital is refused", async () => {
      reply(() =>
        Response.json({
          hospital_id: "h_south",
          cloud_provider: null,
          provider_code: null,
          agreement_ref: null,
          monthly_token_budget: 2_000_000,
          updated_at: null,
          usage: { month: "2026-11", used: 0, reserved: 0 },
        }),
      );
      await expect(client().getModelPolicy("h_north")).rejects.toMatchObject({
        status: 502,
        code: "bad_gateway",
      });
    });

    it("a Gemini policy (cloud_provider null, provider_code gemini) is read as it is", async () => {
      const gemini = {
        hospital_id: "h_north",
        cloud_provider: null,
        provider_code: "gemini",
        agreement_ref: "DPA-2026-0107",
        monthly_token_budget: 500_000,
        own_model: false,
        updated_at: "2026-11-05T09:00:00Z",
        usage: { month: "2026-11", used: 95_000, reserved: 0 },
      };
      reply(() => Response.json(gemini));
      expect(await client().getModelPolicy("h_north")).toEqual(gemini);
    });

    it("a provider the deployment hasn't enabled is a 409 conflict", async () => {
      reply(() => Response.json({ code: "conflict" }, { status: 409 }));
      await expect(
        client().setModelPolicy(
          "h_north",
          {
            cloud_provider: "xai",
            agreement_ref: "AGR-2026-0042",
            monthly_token_budget: 5,
            ...CODE,
          },
          K,
        ),
      ).rejects.toMatchObject({ status: 409, code: "conflict" });
    });
  });

  describe("clearances and the switch", () => {
    it('listClearances({ covers: "me" }) sends covers=me, and leaves out the rest', async () => {
      reply(() =>
        Response.json({
          clearances: [],
          next_cursor: null,
          today: "2026-10-23",
        }),
      );
      await client().listClearances({ covers: "me" });
      await client().listClearances({});
      await client().getClearance("a/b");
      expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual([
        "/api/v1/platform/clearances?covers=me",
        "/api/v1/platform/clearances",
        "/api/v1/platform/clearances/a%2Fb",
      ]);
    });

    it("a letter without its hospital's day is refused, in a list or alone", async () => {
      const refused = { status: 502, code: "bad_gateway" };
      for (const today of [
        undefined,
        "",
        "23 Oct 2026",
        "2026-02-30",
        20261023,
      ]) {
        reply(() => Response.json({ id: "cl_wait", today }));
        await expect(client().getClearance("cl_wait")).rejects.toMatchObject(
          refused,
        );
        await expect(
          client().verifyClearance("cl_wait", { version: 1, ...CODE }, K),
        ).rejects.toMatchObject(refused);
        reply(() =>
          Response.json({
            clearances: [
              { id: "cl_a", today: "2026-10-23" },
              { id: "cl_b", today },
            ],
            next_cursor: null,
          }),
        );
        await expect(client().listClearances({})).rejects.toMatchObject(
          refused,
        );
      }
      reply(() => Response.json({ next_cursor: null }));
      await expect(client().listClearances({})).rejects.toMatchObject(refused);
      reply(LETTERS);
      const { clearances } = await client().listClearances({});
      expect(clearances[0]!.today).toBe("2026-10-23");
    });

    it("a switch reply without Measured Health's day is refused", async () => {
      const refused = { status: 502, code: "bad_gateway" };
      for (const today of [undefined, "", "23 Oct 2026", "2026-02-30", 1]) {
        reply(() => Response.json({ global: {}, hospitals: [], today }));
        const c = client();
        await expect(c.getNamedAccess()).rejects.toMatchObject(refused);
        await expect(
          c.cancelNamedAccess("r", { version: 1 }, K),
        ).rejects.toMatchObject(refused);
        await expect(
          c.lowerNamedAccess(
            {
              hospital: null,
              position: "off",
              reason: "r",
              version: 1,
              ...CODE,
            },
            K,
          ),
        ).rejects.toMatchObject(refused);
      }
      reply(SWITCH);
      expect((await client().getNamedAccess()).today).toBe("2026-10-23");
    });

    it("a page is fetched with apiBlob: an image Accept, no-store, and only PNG or JPEG", async () => {
      reply(png);
      const page = await client().getClearancePage("cl_wait", 1);
      expect(page.type).toBe("image/png");
      const [url, init] = call();
      expect(url).toBe("/api/v1/platform/clearances/cl_wait/pages/1");
      expect(init).toMatchObject({ cache: "no-store", method: "GET" });
      expect((init.headers as Record<string, string>).Accept).toBe(
        "image/png, image/jpeg",
      );
      reply(
        () =>
          new Response("<html></html>", {
            headers: { "Content-Type": "text/html" },
          }),
      );
      await expect(
        client().getClearancePage("cl_wait", 1),
      ).rejects.toMatchObject({ status: 502, code: "bad_gateway" });
      reply(() => Response.json({ code: "not_ready" }, { status: 409 }));
      await expect(
        client().getClearancePage("cl_wait", 1),
      ).rejects.toMatchObject({ status: 409, code: "not_ready" });
    });

    it("every write carries its Idempotency-Key", async () => {
      // Every reply here carries a day: a letter's, or the switch's.
      reply(LETTER);
      const c = client();
      await c.verifyClearance(
        "x",
        { version: 1, ...CODE },
        { idempotencyKey: "a" },
      );
      await c.rejectClearance(
        "x",
        { reason: "unreadable", version: 1, ...CODE },
        { idempotencyKey: "b" },
      );
      await c.revokeClearance(
        "x",
        { reason: "other", note: "n", version: 1, ...CODE },
        { idempotencyKey: "c" },
      );
      await c.requestNamedAccess(
        {
          hospital: null,
          position: "on",
          signoffs: SIGNOFFS,
          version: 1,
          ...CODE,
        },
        { idempotencyKey: "d" },
      );
      await c.approveNamedAccess(
        "r",
        { version: 1, ...CODE },
        { idempotencyKey: "e" },
      );
      await c.cancelNamedAccess("r", { version: 1 }, { idempotencyKey: "f" });
      await c.lowerNamedAccess(
        { hospital: "h_1", position: "off", reason: "r", version: 1, ...CODE },
        { idempotencyKey: "g" },
      );
      expect(
        fetchImpl.mock.calls.map(
          ([, init]) =>
            (init?.headers as Record<string, string>)["Idempotency-Key"],
        ),
      ).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
    });
  });

  describe("platform Analysis", () => {
    it("builds the view's query without nulls, for each view", async () => {
      for (const view of [
        "prevalence",
        "affected",
        "co-occurring",
        "findings",
        "quality",
      ] as const)
        await client().getAnalysisView(view, ANALYSIS_Q);
      await client().getAnalysisView("prevalence", {
        scope: "all",
        hospital: null,
        period: "12m",
        condition: null,
        age_band: null,
        sex: null,
        setting: null,
        specialty: null,
        location: null,
        source: null,
      });
      const urls = fetchImpl.mock.calls.map((c) => c[0] as string);
      expect(urls.slice(0, 5)).toEqual(
        ["prevalence", "affected", "co-occurring", "findings", "quality"].map(
          (v) =>
            `/api/v1/platform/analysis/${v}?scope=hospital&hospital=h_pilot&period=6m&condition=e11&sex=female`,
        ),
      );
      expect(urls[5]).toBe(
        "/api/v1/platform/analysis/prevalence?scope=all&period=12m",
      );
      for (const u of urls) expect(u).not.toMatch(/null|undefined|=&|=$/);
    });

    it("asks for the filters across hospitals with no hospital", async () => {
      await client().getAnalysisFilters("all", null);
      expect(call()[0]).toBe("/api/v1/platform/analysis/filters?scope=all");
    });

    it("sends the Idempotency-Key on recordDownload, and nothing comes back", async () => {
      reply(() => new Response(null, { status: 204 }));
      await expect(
        client().recordDownload({ view: "findings", query: ANALYSIS_Q }, K),
      ).resolves.toBeUndefined();
      const [url, init] = call();
      expect(url).toBe("/api/v1/platform/analysis/downloads");
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
        "key-1",
      );
      expect(JSON.parse(String(init.body))).toEqual({
        view: "findings",
        query: ANALYSIS_Q,
      });
    });

    it("a refused download is the server's refusal, so no file is made", async () => {
      reply(() => Response.json({ code: "analysis_off" }, { status: 403 }));
      await expect(
        client().recordDownload({ view: "findings", query: ANALYSIS_Q }, K),
      ).rejects.toMatchObject({ status: 403, code: "analysis_off" });
    });

    it("a view refusal keeps its code", async () => {
      reply(() => Response.json({ code: "too_many_filters" }, { status: 422 }));
      await expect(
        client().getAnalysisView("quality", ANALYSIS_Q),
      ).rejects.toMatchObject({ status: 422, code: "too_many_filters" });
    });

    it("reads the trail's export as a Blob, named by day and type", async () => {
      reply(
        () =>
          new Response("When,Who\r\n", {
            headers: { "Content-Type": "text/csv" },
          }),
      );
      const { filename, blob } = await client().exportAnalysisAccess({});
      expect(call()[0]).toBe("/api/v1/platform/audit/analysis-access/export");
      expect(blob).toBeInstanceOf(Blob);
      expect(await blob.text()).toBe("When,Who\r\n");
      expect(filename).toMatch(/^mhai-analysis-access-\d{4}-\d{2}-\d{2}\.csv$/);
      reply(
        () =>
          new Response(new Uint8Array([80, 75]), {
            headers: { "Content-Type": "application/zip" },
          }),
      );
      const zip = await client().exportAnalysisAccess({});
      expect(zip.filename).toMatch(/\.zip$/);
    });

    it("an export of any other type is a bad gateway", async () => {
      reply(
        () =>
          new Response("<html>", { headers: { "Content-Type": "text/html" } }),
      );
      await expect(client().exportAnalysisAccess({})).rejects.toMatchObject({
        status: 502,
        code: "bad_gateway",
      });
    });
  });

  describe("against the proxy's shape table", () => {
    beforeEach(() => {
      vi.stubEnv("PLATFORM_SESSION_SECRET", "p".repeat(40));
      vi.stubEnv("MHAI_API_URL", "http://api.test/");
      // Analysis is dark until it is signed off.
      vi.stubEnv("ANALYSIS_SIGNED_OFF", "true");
    });
    afterEach(() => vi.unstubAllEnvs());
    const HANDLERS = { GET, POST, PATCH, PUT, DELETE } as Record<
      string,
      (r: Request, c: unknown) => Promise<Response>
    >;

    it.each(ROWS)(
      "the proxy accepts %s",
      async (_name, run, _method, _path, _body, file) => {
        if (file) reply(file);
        await run(client());
        const [url, init] = call();
        const u = new URL(url, "http://platform.test");
        const path = u.pathname
          .replace(/^\/api\/v1\//, "")
          .split("/")
          .map(decodeURIComponent);
        const req = new Request(u, {
          method: init.method,
          headers: {
            host: "platform.test",
            origin: "http://platform.test",
            ...(init.headers as Record<string, string>),
          },
          body: init.body,
        });
        const res = await HANDLERS[init.method!]!(req, {
          params: Promise.resolve({ path }),
        });
        // Past the shape check, a request with no session is signed out.
        expect(res.status).toBe(401);
      },
    );

    it("refuses a shape the client never makes", async () => {
      const res = await GET(
        new Request("http://platform.test/api/v1/platform/nope"),
        { params: Promise.resolve({ path: ["platform", "nope"] }) },
      );
      expect(res.status).toBe(404);
    });
  });
});

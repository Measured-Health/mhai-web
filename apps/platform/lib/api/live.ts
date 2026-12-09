import { ApiError } from "@mhai/api-client/errors";
import { createApiRequest, keyHeader } from "@mhai/api-client/request";
import { reportUnauthorized } from "@/lib/auth/events";
import { TooManyRowsError } from "./audit-contract";
import { liveAudit } from "./live-audit";
import {
  BlockedError,
  type PlatformClient,
  type RemovalBlock,
  type WriteOpts,
} from "./contract";
import type { EmrClient } from "./emr-contract";
import {
  readConnection,
  readConnections,
  readConnectorTypes,
} from "./emr-schema";
import { dayLabel } from "@mhai/ui/clearances";
import { analysisQueryParams, type AnalysisClient } from "./analysis-contract";
import type {
  Clearance,
  ClearancesClient,
  NamedAccessOut,
} from "./clearances-contract";
import type { HoldsClient } from "./holds-contract";
import {
  readActivity,
  readEmailPref,
  readHold,
  readHolds,
  readHospital,
  readHospitals,
  readTeam,
  readTeamMember,
} from "./admin-schema";
import { readHospitalInteractive } from "./interactive-contract";
import { readHospitalNotesInput } from "./notes-input-contract";
import { readModelPolicy } from "./model-policy-contract";
import { readEmrRuleSet } from "./emr-rule-set-contract";
import { readGuardrailPeriods } from "../analytics/guardrails";
import type { SettingsClient } from "./settings-contract";

const { apiRequest, apiBlob } = createApiRequest({
  prefix: "/api/v1",
  onUnauthorized: reportUnauthorized,
});

const BLOCKS: readonly RemovalBlock[] = [
  "legal_hold",
  "retention",
  "export_required",
];

/** Marks a read as background: the proxy won't count it as activity. */
const BACKGROUND = { "X-MHAI-Background": "1" };

/** `?a=1&b=2` from the filters that are set, or "". */
function query(q: Record<string, string | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/**
 * The live client's one way to call the API: a path under /platform, the
 * method, the body, the write's key and any extra headers. Each area's
 * client is built on it.
 */
export type LiveOk = <T>(
  path: string,
  method?: string,
  body?: unknown,
  opts?: WriteOpts,
  extraHeaders?: Record<string, string>,
) => Promise<T>;

/**
 * Legal holds (Plan 8a): rows `platform/legal-holds…` of the shape table.
 * Every reply read strictly (core openapi 1.26.0): 502 when it doesn't match.
 * Editing a hold and undoing a lift are 501 `not_implemented` in core.
 */
function holdsLive(ok: LiveOk): HoldsClient {
  const hold = (x: string, rest = "") =>
    `/legal-holds/${encodeURIComponent(x)}${rest}`;
  return {
    listHolds: (q) =>
      ok<unknown>(
        `/legal-holds${query({
          status: q.status,
          hospital: q.hospital,
          q: q.q,
          cursor: q.cursor,
        })}`,
      ).then(readHolds),
    getHold: (x) => ok<unknown>(hold(x)).then(readHold),
    placeHold: (b, o) =>
      ok<unknown>("/legal-holds", "POST", b, o).then(readHold),
    editHold: (x, b, o) => ok<unknown>(hold(x), "PATCH", b, o).then(readHold),
    requestLift: (x, b, o) =>
      ok<unknown>(hold(x, "/lift"), "POST", b, o).then(readHold),
    approveLift: (x, b, o) =>
      ok<unknown>(hold(x, "/lift/approve"), "POST", b, o).then(readHold),
    cancelLift: (x, b, o) =>
      ok<unknown>(hold(x, "/lift/cancel"), "POST", b, o).then(readHold),
    undoLift: (x, b, o) =>
      ok<unknown>(hold(x, "/lift/undo"), "POST", b, o).then(readHold),
  };
}

/** Platform settings (Plan 8c): rows `platform/settings…` of the shape table. */
function settingsLive(ok: LiveOk): SettingsClient {
  const id = encodeURIComponent;
  const request = (x: string, rest: string) =>
    `/settings/requests/${id(x)}${rest}`;
  return {
    getSettings: () => ok("/settings"),
    previewRetention: (type, days) =>
      ok(
        `/settings/retention/${id(type)}/preview${query({ days: String(days) })}`,
      ),
    setRetention: (type, b, o) =>
      ok(`/settings/retention/${id(type)}`, "PUT", b, o),
    setCleanUpPaused: (b, o) => ok("/settings/retention-pause", "PUT", b, o),
    setTriage: (b, o) => ok("/settings/triage", "PUT", b, o),
    approveRequest: (x, b, o) => ok(request(x, "/approve"), "POST", b, o),
    cancelRequest: (x, b, o) => ok(request(x, "/cancel"), "POST", b, o),
    resetFeedbackBuffer: (b, o) =>
      ok("/settings/feedback-buffer/reset", "POST", b, o),
  };
}

/** Record connections (Plan 13): rows `platform/emr…` of the shape table. */
function emrLive(ok: LiveOk): EmrClient {
  const id = encodeURIComponent;
  const connection = (x: string, rest = "") =>
    `/emr/connections/${id(x)}${rest}`;
  // Every reply read strictly (core openapi 1.20.0): 502 when it doesn't match.
  return {
    listConnectorTypes: () =>
      ok<unknown>("/emr/connector-types").then(readConnectorTypes),
    listConnections: (q) =>
      ok<unknown>(
        `/emr/connections${query({ hospital: q.hospital, state: q.state })}`,
      ).then(readConnections),
    getConnection: (x) => ok<unknown>(connection(x)).then(readConnection),
    addConnection: (hospital, b, o) =>
      ok<unknown>(
        `/hospitals/${id(hospital)}/emr/connections`,
        "POST",
        b,
        o,
      ).then(readConnection),
    updateConnection: (x, b, o) =>
      ok<unknown>(connection(x), "PATCH", b, o).then(readConnection),
    setConnectionEnabled: (x, b, o) =>
      ok<unknown>(connection(x, "/enabled"), "PUT", b, o).then(readConnection),
    testConnection: (x, o) =>
      ok<unknown>(connection(x, "/test"), "POST", undefined, o).then(
        readConnection,
      ),
  };
}

/** The trail's export is a CSV, or a zip with the cited letters. */
const TRAIL_TYPES = ["text/csv", "application/zip"] as const;

/**
 * Platform Analysis (Plan 12, §14.12): rows `platform/analysis…` and
 * `platform/audit/analysis-access…` of the shape table. The view's query
 * leaves out what is not set.
 */
function analysisLive(ok: LiveOk, blob: LiveBlob): AnalysisClient {
  return {
    getAnalysisStatus: () => ok("/analysis/status"),
    getAnalysisFilters: (scope, hospital) =>
      ok(
        `/analysis/filters${query({ scope, hospital: hospital ?? undefined })}`,
      ),
    getAnalysisView: (view, q) =>
      ok(`/analysis/${view}?${analysisQueryParams(q)}`),
    async recordDownload(b, o) {
      await ok("/analysis/downloads", "POST", b, o);
    },
    listAnalysisAccess: (q) =>
      ok(
        `/audit/analysis-access${query({
          hospital: q.hospital,
          kind: q.kind,
          cursor: q.cursor,
        })}`,
      ),
    async exportAnalysisAccess(q) {
      const file = await blob(
        `/audit/analysis-access/export${query({
          hospital: q.hospital,
          kind: q.kind,
        })}`,
        TRAIL_TYPES,
      );
      const day = new Date().toISOString().slice(0, 10);
      const ext = file.type.toLowerCase().startsWith("application/zip")
        ? "zip"
        : "csv";
      return { filename: `mhai-analysis-access-${day}.${ext}`, blob: file };
    },
  };
}

/**
 * A file under /platform, never cached: refused like any call, and 502
 * `bad_gateway` when it isn't one of the `accept` types.
 */
export type LiveBlob = (
  path: string,
  accept: readonly string[],
) => Promise<Blob>;

/** The page images a letter is viewed as: never the file itself. */
const PAGE_TYPES = ["image/png", "image/jpeg"] as const;

/**
 * A letter must carry its hospital's day, and the switch Measured Health's
 * (what a sign-off date is checked against): one without a real `today`
 * (YYYY-MM-DD) fails closed, as a bad reply, rather than have the browser
 * guess the day.
 */
function withDay<T extends { today: string }>(c: T): T {
  const today = (c as { today?: unknown } | null)?.today;
  try {
    if (typeof today === "string" && dayLabel(today)) return c;
  } catch {
    // Not a calendar day: refused below.
  }
  throw new ApiError(502, "bad_gateway");
}

/**
 * Clearance letters and the named-access switch (Plan 11b): rows
 * `platform/clearances…` and `platform/named-access…` of the shape table.
 */
function clearancesLive(ok: LiveOk, blob: LiveBlob): ClearancesClient {
  const id = encodeURIComponent;
  const letter = (x: string, rest = "") => `/clearances/${id(x)}${rest}`;
  const request = (x: string, rest: string) =>
    `/named-access/requests/${id(x)}${rest}`;
  return {
    listClearances: async (q) => {
      const r: Awaited<ReturnType<ClearancesClient["listClearances"]>> =
        await ok(
          `/clearances${query({
            status: q.status,
            hospital: q.hospital,
            covers: q.covers,
            cursor: q.cursor,
          })}`,
        );
      if (!Array.isArray(r?.clearances)) throw new ApiError(502, "bad_gateway");
      return { ...r, clearances: r.clearances.map(withDay) };
    },
    getClearance: (x) => ok<Clearance>(letter(x)).then(withDay),
    getClearancePage: (x, n) =>
      blob(letter(x, `/pages/${Math.trunc(n)}`), PAGE_TYPES),
    verifyClearance: (x, b, o) =>
      ok<Clearance>(letter(x, "/verify"), "POST", b, o).then(withDay),
    rejectClearance: (x, b, o) =>
      ok<Clearance>(letter(x, "/reject"), "POST", b, o).then(withDay),
    revokeClearance: (x, b, o) =>
      ok<Clearance>(letter(x, "/revoke"), "POST", b, o).then(withDay),
    getNamedAccess: () => ok<NamedAccessOut>("/named-access").then(withDay),
    requestNamedAccess: (b, o) =>
      ok<NamedAccessOut>("/named-access/requests", "POST", b, o).then(withDay),
    approveNamedAccess: (x, b, o) =>
      ok<NamedAccessOut>(request(x, "/approve"), "POST", b, o).then(withDay),
    cancelNamedAccess: (x, b, o) =>
      ok<NamedAccessOut>(request(x, "/cancel"), "POST", b, o).then(withDay),
    lowerNamedAccess: (b, o) =>
      ok<NamedAccessOut>("/named-access/lower", "POST", b, o).then(withDay),
  };
}

/**
 * The platform API through this app's /api/v1 proxy (the token stays
 * server-side). Every path is a row of the proxy's shape table.
 */
export function createLivePlatformClient({
  fetchImpl = (...a: Parameters<typeof fetch>) => fetch(...a),
}: { fetchImpl?: typeof fetch } = {}): PlatformClient {
  const ok: LiveOk = async <T>(
    path: string,
    method = "GET",
    body?: unknown,
    opts?: WriteOpts,
    extraHeaders?: Record<string, string>,
  ): Promise<T> => {
    const { res, data } = await apiRequest(fetchImpl, `/platform${path}`, {
      method,
      body,
      headers: { ...keyHeader(opts), ...extraHeaders },
    });
    if (!res.ok) {
      const code = typeof data?.code === "string" ? data.code : "error";
      if (res.status === 409 && code === "blocked") {
        const list = Array.isArray(data?.blocking) ? data.blocking : [];
        throw new BlockedError(
          list.filter((b): b is RemovalBlock =>
            (BLOCKS as readonly unknown[]).includes(b),
          ),
        );
      }
      if (
        res.status === 422 &&
        code === "too_many_rows" &&
        typeof data?.rows === "number" &&
        Number.isSafeInteger(data.rows) &&
        data.rows >= 0
      )
        throw new TooManyRowsError(data.rows);
      throw new ApiError(res.status, code);
    }
    return data as T;
  };

  const blob: LiveBlob = (path, accept) =>
    apiBlob(fetchImpl, `/platform${path}`, accept);

  const id = encodeURIComponent;
  const h = (hospital: string, rest = "") =>
    `/hospitals/${id(hospital)}${rest}`;

  return {
    // The list and the page (core 1.25.0), read strictly.
    listHospitals: (q) =>
      ok<unknown>(
        `/hospitals${query({ status: q.status, q: q.q, cursor: q.cursor })}`,
      ).then(readHospitals),
    // Its reply is the hospital as its page reads it (core 1.38.0).
    addHospital: (b, o) =>
      ok<unknown>("/hospitals", "POST", b, o).then(readHospital),
    getHospital: (x) => ok<unknown>(h(x)).then(readHospital),
    updateHospital: (x, b, o) => ok(h(x), "PATCH", b, o),
    deactivate: (x, b, o) => ok(h(x, "/deactivate"), "POST", b, o),
    reactivate: (x, b, o) => ok(h(x, "/reactivate"), "POST", b, o),
    activate: (x, b, o) => ok(h(x, "/activate"), "POST", b, o),
    requestRemoval: (x, b, o) => ok(h(x, "/removal"), "POST", b, o),
    approveRemoval: (x, b, o) => ok(h(x, "/removal/approve"), "POST", b, o),
    cancelRemoval: (x, o) => ok(h(x, "/removal/cancel"), "POST", undefined, o),
    getSso: (x) => ok(h(x, "/sso")),
    saveSso: (x, b, o) => ok(h(x, "/sso"), "PUT", b, o),
    testSso: (x, o) => ok(h(x, "/sso/test"), "POST", undefined, o),
    // The AI model (Plan 14): read through the reader, which fails closed.
    getModelPolicy: (x) =>
      ok(h(x, "/model-policy")).then((r) => readModelPolicy(r, x)),
    setModelPolicy: (x, b, o) =>
      ok(h(x, "/model-policy"), "PUT", b, o).then((r) => readModelPolicy(r, x)),
    // Interactive consultations (core 1.51.0): read through the reader,
    // which fails closed. The code goes in the body only when raising.
    getInteractive: (x) =>
      ok(h(x, "/interactive")).then((r) => readHospitalInteractive(r, x)),
    setInteractive: (x, b, o) =>
      ok(h(x, "/interactive"), "PUT", b, o).then((r) =>
        readHospitalInteractive(r, x),
      ),
    // "Paste your clinical notes" (core 1.54.0): read through the reader,
    // which fails closed. The code goes in the body only when turning on.
    getNotesInput: (x) =>
      ok(h(x, "/notes-input")).then((r) => readHospitalNotesInput(r, x)),
    setNotesInput: (x, b, o) =>
      ok(h(x, "/notes-input"), "PUT", b, o).then((r) =>
        readHospitalNotesInput(r, x),
      ),
    // The EMR rule set (core 1.20.0): read through the reader, which fails closed.
    getEmrRuleSet: (x) =>
      ok(h(x, "/emr-rule-set")).then((r) => readEmrRuleSet(r, x)),
    setEmrRuleSet: (x, b, o) =>
      ok(h(x, "/emr-rule-set"), "PUT", b, o).then((r) => readEmrRuleSet(r, x)),
    inviteAdmin: (x, b, o) => ok(h(x, "/invites"), "POST", b, o),
    resendInvite: (x, inv, o) =>
      ok(h(x, `/invites/${id(inv)}/resend`), "POST", undefined, o),
    // The team (core 1.26.0; invites 1.43.0), read strictly.
    listTeam: () => ok<unknown>("/team").then(readTeam),
    inviteTeam: (b, o) =>
      ok<unknown>("/team/invites", "POST", b, o).then(readTeamMember),
    changeRole: (m, b, o) =>
      ok<unknown>(`/team/${id(m)}`, "PATCH", b, o).then(readTeamMember),
    async removeMember(m, b, o) {
      await ok(`/team/${id(m)}`, "DELETE", b, o);
    },
    listActivity: (q) =>
      ok<unknown>(
        `/activity${query({ hospital: q.hospital, cursor: q.cursor })}`,
      ).then(readActivity),
    getAnalytics: (period) => ok(`/analytics${query({ period })}`),
    getChangeSeries: (c, period) =>
      ok(`/analytics/changes/${id(c)}/series${query({ period })}`),
    getHospitalSeries: (x, measure, period) =>
      ok(`/analytics/hospitals/${id(x)}/series${query({ measure, period })}`),
    followUp: (c, b, o) =>
      ok(`/analytics/changes/${id(c)}/follow-up`, "PUT", b, o),
    undoFollowUp: (c, b, o) =>
      ok(`/analytics/changes/${id(c)}/follow-up`, "DELETE", b, o),
    // Guardrail statistics on calendar periods (F20), read strictly.
    getGuardrailPeriods: (period) =>
      ok(`/guardrails/periods${query({ period })}`).then((r) =>
        readGuardrailPeriods(r, period),
      ),
    // The bell's poll is background: it must not count as activity (the
    // proxy then leaves the server's idle clock alone).
    listNotifications: () =>
      ok("/notifications", "GET", undefined, undefined, BACKGROUND),
    markSeen: (b, o) => ok("/notifications/seen", "POST", b, o),
    getEmailPref: () => ok<unknown>("/me/analytics-email").then(readEmailPref),
    setEmailPref: (b, o) =>
      ok<unknown>("/me/analytics-email", "PUT", b, o).then(readEmailPref),
    ...liveAudit(ok, blob),
    // The health poll is background too: it must not keep a session alive.
    getHealth: (o) =>
      ok(
        "/health",
        "GET",
        undefined,
        undefined,
        o?.background ? BACKGROUND : undefined,
      ),
    listJobs: (q) =>
      ok(
        `/jobs${query({
          status: q.status,
          type: q.type,
          hospital: q.hospital,
          kind: q.kind,
          cursor: q.cursor,
        })}`,
      ),
    retryJobs: (b, o) => ok("/jobs/retry", "POST", b, o),
    cancelJobs: (b, o) => ok("/jobs/cancel", "POST", b, o),
    ...holdsLive(ok),
    ...settingsLive(ok),
    ...emrLive(ok),
    ...clearancesLive(ok, blob),
    ...analysisLive(ok, blob),
  };
}

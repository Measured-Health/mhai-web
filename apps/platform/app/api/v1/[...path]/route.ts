import { z } from "zod";
import { NEW_BACKUP_CODE_HEADER, readBackupCode } from "@mhai/api-client/codes";
import { analysisSignedOff } from "@/lib/server/features";
import { refreshSession, refreshWithinMs } from "@/lib/server/refresh";
import {
  apiBase,
  forbidden,
  json,
  platformFetch,
  sameOrigin,
  sessionExpired,
} from "@/lib/server/http";
import {
  activeSession,
  clearSession,
  endSession,
  readSession,
} from "@/lib/server/session";

const MAX_BODY = 64 * 1024;
const TIMEOUT_MS = 30_000;
const ID = /^[A-Za-z0-9_-]+$/; // ids are opaque; no dots, slashes or escapes
const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Exactly the calls the platform client makes, and nothing else. `{id}`
 * stands for one opaque id; every other segment must match exactly.
 */
const SHAPES: readonly (readonly [string, string])[] = [
  ["GET", "platform/hospitals"],
  ["POST", "platform/hospitals"],
  ["GET", "platform/hospitals/{id}"],
  ["PATCH", "platform/hospitals/{id}"],
  ["POST", "platform/hospitals/{id}/deactivate"],
  ["POST", "platform/hospitals/{id}/reactivate"],
  ["POST", "platform/hospitals/{id}/activate"],
  ["POST", "platform/hospitals/{id}/removal"],
  ["POST", "platform/hospitals/{id}/removal/approve"],
  ["POST", "platform/hospitals/{id}/removal/cancel"],
  ["GET", "platform/hospitals/{id}/sso"],
  ["PUT", "platform/hospitals/{id}/sso"],
  ["POST", "platform/hospitals/{id}/sso/test"],
  ["GET", "platform/hospitals/{id}/model-policy"],
  ["PUT", "platform/hospitals/{id}/model-policy"],
  ["GET", "platform/hospitals/{id}/interactive"],
  ["PUT", "platform/hospitals/{id}/interactive"],
  ["GET", "platform/hospitals/{id}/notes-input"],
  ["PUT", "platform/hospitals/{id}/notes-input"],
  ["GET", "platform/hospitals/{id}/emr-rule-set"],
  ["PUT", "platform/hospitals/{id}/emr-rule-set"],
  ["POST", "platform/hospitals/{id}/invites"],
  ["POST", "platform/hospitals/{id}/invites/{id}/resend"],
  ["GET", "platform/team"],
  ["POST", "platform/team/invites"],
  ["PATCH", "platform/team/{id}"],
  ["DELETE", "platform/team/{id}"],
  ["GET", "platform/activity"],
  ["GET", "platform/analytics"],
  ["GET", "platform/guardrails/periods"],
  ["GET", "platform/analytics/changes/{id}/series"],
  ["GET", "platform/analytics/hospitals/{id}/series"],
  ["PUT", "platform/analytics/changes/{id}/follow-up"],
  ["DELETE", "platform/analytics/changes/{id}/follow-up"],
  ["GET", "platform/notifications"],
  ["POST", "platform/notifications/seen"],
  ["GET", "platform/me/analytics-email"],
  ["PUT", "platform/me/analytics-email"],
  ["GET", "platform/health"],
  ["GET", "platform/jobs"],
  ["POST", "platform/jobs/retry"],
  ["POST", "platform/jobs/cancel"],
  ["GET", "platform/legal-holds"],
  ["POST", "platform/legal-holds"],
  ["GET", "platform/legal-holds/{id}"],
  ["PATCH", "platform/legal-holds/{id}"],
  ["POST", "platform/legal-holds/{id}/lift"],
  ["POST", "platform/legal-holds/{id}/lift/approve"],
  ["POST", "platform/legal-holds/{id}/lift/cancel"],
  ["POST", "platform/legal-holds/{id}/lift/undo"],
  ["GET", "platform/settings"],
  ["GET", "platform/settings/retention/{id}/preview"],
  ["PUT", "platform/settings/retention/{id}"],
  ["PUT", "platform/settings/retention-pause"],
  ["PUT", "platform/settings/triage"],
  ["POST", "platform/settings/requests/{id}/approve"],
  ["POST", "platform/settings/requests/{id}/cancel"],
  ["POST", "platform/settings/feedback-buffer/reset"],
  ["GET", "platform/audit"],
  ["GET", "platform/audit/people"],
  ["GET", "platform/audit/hospitals"],
  ["GET", "platform/audit/{id}"],
  ["GET", "platform/audit/{id}/patients"],
  ["POST", "platform/audit/undisplayable"],
  ["GET", "platform/audit/named-access"],
  ["GET", "platform/audit/exports"],
  ["POST", "platform/audit/exports"],
  ["GET", "platform/audit/exports/{id}/file"],
  ["POST", "platform/audit/verify"],
  ["GET", "platform/audit/verify/status"],
  ["GET", "platform/audit/verify/runs"],
  ["GET", "platform/audit/verify/runs/{id}"],
  ["POST", "platform/audit/verify/runs/{id}/outcome"],
  ["GET", "platform/emr/connector-types"],
  ["GET", "platform/emr/connections"],
  ["POST", "platform/hospitals/{id}/emr/connections"],
  ["GET", "platform/emr/connections/{id}"],
  ["PATCH", "platform/emr/connections/{id}"],
  ["PUT", "platform/emr/connections/{id}/enabled"],
  ["POST", "platform/emr/connections/{id}/test"],
  ["GET", "platform/clearances"],
  ["GET", "platform/clearances/{id}"],
  ["GET", "platform/clearances/{id}/pages/{id}"],
  ["POST", "platform/clearances/{id}/verify"],
  ["POST", "platform/clearances/{id}/reject"],
  ["POST", "platform/clearances/{id}/revoke"],
  ["GET", "platform/named-access"],
  ["POST", "platform/named-access/requests"],
  ["POST", "platform/named-access/requests/{id}/approve"],
  ["POST", "platform/named-access/requests/{id}/cancel"],
  ["POST", "platform/named-access/lower"],
  ["GET", "platform/analysis/status"],
  ["GET", "platform/analysis/filters"],
  ["GET", "platform/analysis/prevalence"],
  ["GET", "platform/analysis/affected"],
  ["GET", "platform/analysis/co-occurring"],
  ["GET", "platform/analysis/findings"],
  ["GET", "platform/analysis/quality"],
  ["POST", "platform/analysis/downloads"],
  ["GET", "platform/audit/analysis-access"],
  ["GET", "platform/audit/analysis-access/export"],
];

/**
 * The shapes that return a file, not JSON: the only types each may carry
 * (anything else from upstream is 502 `bad_gateway`), and whether it is
 * shown in the page (`inline`, never sniffed) rather than saved.
 */
const FILES: ReadonlyMap<
  string,
  { types: readonly string[]; inline: boolean }
> = new Map([
  [
    "GET platform/audit/exports/{id}/file",
    { types: ["text/csv", "application/zip"], inline: false },
  ],
  // The access trail's export: the file as the server built it.
  [
    "GET platform/audit/analysis-access/export",
    { types: ["text/csv", "application/zip"], inline: false },
  ],
  // A letter's page, drawn by the server: never the letter's file itself.
  [
    "GET platform/clearances/{id}/pages/{id}",
    { types: ["image/png", "image/jpeg"], inline: true },
  ],
]);

/**
 * The only writes an auditor may make, as `METHOD shape` rows of the table
 * above: the audit writes (reporting an entry, exporting, running a check,
 * noting its outcome) are the auditor's job. None of them is an admin
 * action. Every other write needs a platform admin, marking notifications
 * seen included (core 1.26.0 makes it a write rule).
 */
const AUDITOR_WRITES: ReadonlySet<string> = new Set([
  "POST platform/audit/undisplayable",
  "POST platform/audit/exports",
  "POST platform/audit/verify",
  "POST platform/audit/verify/runs/{id}/outcome",
]);

/**
 * The Analysis shapes (Plan 12): for platform admins only. An auditor is
 * refused with 403 before anything goes upstream, though they read the
 * access trail (`platform/audit/analysis-access`) like any other audit read.
 */
const ADMIN_ONLY_READS: ReadonlySet<string> = new Set([
  "GET platform/analysis/status",
  "GET platform/analysis/filters",
  "GET platform/analysis/prevalence",
  "GET platform/analysis/affected",
  "GET platform/analysis/co-occurring",
  "GET platform/analysis/findings",
  "GET platform/analysis/quality",
  "POST platform/analysis/downloads",
]);

/**
 * The same set is off until sign-off (`ANALYSIS_SIGNED_OFF`): the deployment
 * keeps it dark whatever the server says, with 404, as if it did not exist.
 * It can only keep Analysis off, never turn it on.
 */
const SIGNED_OFF_GATE: ReadonlySet<string> = ADMIN_ONLY_READS;

/**
 * The analytics calls' query strings and bodies (core openapi.yaml 1.15.0),
 * checked strictly before anything goes upstream: only these keys, only
 * these values, else 422 `validation_failed` (core's own code). A finished
 * calendar period only (R41a); the series measures until alerts exist.
 */
const PERIOD = z.enum(["week", "month", "quarter"]);
const PERIOD_QUERY = z.strictObject({ period: PERIOD });
const FORMAT_OR_SEPARATOR = /[\p{Cf}\p{Zl}\p{Zp}]/u;
/** A control character other than a newline, a format character or a separator. */
function refusedChar(ch: string): boolean {
  const c = ch.codePointAt(0)!;
  if (c === 0x0a) return false;
  return c < 0x20 || (c >= 0x7f && c <= 0x9f) || FORMAT_OR_SEPARATOR.test(ch);
}
/** 1 to 500 characters; newlines allowed, no other control or format character. */
const NOTE = z
  .string()
  .refine((s) => {
    const n = [...s].length;
    return n >= 1 && n <= 500;
  })
  .refine((s) => ![...s].some(refusedChar));
const VERSION = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const QUERIES: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  ["GET platform/analytics", PERIOD_QUERY],
  ["GET platform/guardrails/periods", PERIOD_QUERY],
  ["GET platform/analytics/changes/{id}/series", PERIOD_QUERY],
  [
    "GET platform/analytics/hospitals/{id}/series",
    z.strictObject({
      measure: z.enum(["questions_per_clinician", "needs_review_share"]),
      period: PERIOD,
    }),
  ],
]);
/**
 * The AI model's write (core 1.16.0, `setHospitalModelPolicy`): the
 * providers core takes, Google Gemini among them, or null for off; the
 * agreement reference's shape; a whole-number limit; our own model's switch
 * (core 1.35.0), never on with a provider; and the step-up code. Core still
 * decides (a provider with no reference, one not enabled here, our own model
 * on a server that doesn't serve it).
 */
const MODEL_POLICY_IN = z
  .strictObject({
    cloud_provider: z.enum(["openai", "anthropic", "xai", "gemini"]).nullable(),
    agreement_ref: z
      .string()
      .regex(/^(DEMO-SYNTHETIC|(AGR|DPA)-[0-9]{4}-[0-9]{2,8})$/)
      .nullable()
      .optional(),
    monthly_token_budget: z.number().int().min(1).max(1_000_000_000),
    own_model: z.boolean().optional(),
    mfa_code: z.string().optional(),
    backup_code: z.string().optional(),
  })
  .refine((b) => b.own_model !== true || b.cloud_provider === null);
/**
 * Interactive consultations' write (core 1.51.0, `setHospitalInteractive`):
 * any of the position, the limits (each one of core's choices, with the
 * settings version) and the ceilings (a choice, or null to remove one), and
 * the step-up code. Core still decides whether the code is needed and the
 * route.
 */
const IC_LIMIT_CHOICES = {
  follow_ups: [0, 1, 3, 5, 10],
  clarify_rounds: [0, 1, 2, 3],
  clarify_items: [1, 2, 3],
  open_hours: [1, 4, 12, 24],
  turns_per_hour: [10, 20, 30, 60],
} as const;
const icChoice = (k: keyof typeof IC_LIMIT_CHOICES) =>
  z
    .number()
    .int()
    .refine((n) => (IC_LIMIT_CHOICES[k] as readonly number[]).includes(n));
const IC_LIMITS_IN = z.strictObject({
  follow_ups: icChoice("follow_ups").optional(),
  clarify_rounds: icChoice("clarify_rounds").optional(),
  clarify_items: icChoice("clarify_items").optional(),
  open_hours: icChoice("open_hours").optional(),
  turns_per_hour: icChoice("turns_per_hour").optional(),
});
const IC_CEILINGS_IN = z.strictObject({
  follow_ups: icChoice("follow_ups").nullable().optional(),
  clarify_rounds: icChoice("clarify_rounds").nullable().optional(),
  clarify_items: icChoice("clarify_items").nullable().optional(),
  open_hours: icChoice("open_hours").nullable().optional(),
  turns_per_hour: icChoice("turns_per_hour").nullable().optional(),
});
const INTERACTIVE_IN = z
  .strictObject({
    position: z
      .enum(["off", "shadow", "clarify", "clarify_and_follow_ups"])
      .optional(),
    limits: IC_LIMITS_IN.optional(),
    settings_version: VERSION.optional(),
    ceilings: IC_CEILINGS_IN.optional(),
    mfa_code: z.string().max(64).optional(),
    backup_code: z.string().max(64).optional(),
  })
  // Something to change; limits only with the version they were read at.
  .refine(
    (b) =>
      b.position !== undefined ||
      (b.limits !== undefined && Object.keys(b.limits).length > 0) ||
      (b.ceilings !== undefined && Object.keys(b.ceilings).length > 0),
  )
  .refine((b) => b.limits === undefined || b.settings_version !== undefined);
/**
 * "Paste your clinical notes" (core 1.54.0, `setHospitalNotesInput`): on or
 * off, and the step-up code. Core decides that turning on needs the code.
 */
const NOTES_INPUT_IN = z.strictObject({
  enabled: z.boolean(),
  mfa_code: z.string().max(64).optional(),
  backup_code: z.string().max(64).optional(),
});
/** A hold's reference and a lift's authority: a document reference. */
const DOCUMENT_REFERENCE = z.string().regex(/^[A-Z]{2,8}-[0-9]{4}-[0-9]{2,8}$/);
const STEP_UP = {
  mfa_code: z.string().max(64).optional(),
  backup_code: z.string().max(64).optional(),
};
/**
 * The team and legal hold writes (core 1.26.0): a role change with step-up;
 * a hold that keeps every record, with no free text and no names (no
 * `from`, `to`, `note` or `asked_by`); a lift whose authority is a document
 * reference, with no note.
 */
const TEAM_ROLE_IN = z.strictObject({
  role: z.enum(["platform_admin", "auditor"]),
  version: VERSION,
  ...STEP_UP,
});
/**
 * A team invite (core 1.43.0, `invitePlatformTeam`): exactly the form's
 * fields, a platform role, and the step-up code. Core still decides the
 * rest (the name's and email's rules, an email already used).
 */
const TEAM_INVITE_IN = z.strictObject({
  name: z.string().max(200),
  email: z.string().max(320),
  role: z.enum(["platform_admin", "auditor"]),
  ...STEP_UP,
});
const PLACE_HOLD_IN = z.strictObject({
  hospital_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  reason: z.enum([
    "court_case",
    "regulator",
    "complaint",
    "investigation",
    "other",
  ]),
  reference: DOCUMENT_REFERENCE,
  review_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ...STEP_UP,
});
const LIFT_IN = z.strictObject({
  reason: z.enum(["case_closed", "withdrawn", "mistake", "other"]),
  authority: DOCUMENT_REFERENCE,
  ...STEP_UP,
});
/**
 * The EMR rule set's write (core 1.20.0, `setHospitalEMRRuleSet`): both keys,
 * a version and its SHA-256 or both null (shadow), and the step-up code.
 */
const EMR_RULE_SET_IN = z
  .strictObject({
    version: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
      .nullable(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    mfa_code: z.string().optional(),
    backup_code: z.string().optional(),
  })
  .refine((b) => (b.version === null) === (b.sha256 === null));
/**
 * Adding a hospital (core 1.38.0, `POST /platform/hospitals`): exactly the
 * form's fields, the country as a 2-letter code, and the step-up code.
 * Core still decides the rest (an assigned code, a free short code, names).
 */
const HOSPITAL_IN = z.strictObject({
  name: z.string().max(200),
  short_code: z.string().max(16),
  country: z.string().regex(/^[A-Za-z]{2}$/),
  time_zone: z.string().max(64),
  email_domains: z.array(z.string().max(253)).max(20),
  first_admin: z.strictObject({
    name: z.string().max(200),
    email: z.string().max(320),
  }),
  ...STEP_UP,
});
const BODIES: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  ["POST platform/hospitals", HOSPITAL_IN],
  ["PUT platform/hospitals/{id}/emr-rule-set", EMR_RULE_SET_IN],
  ["PUT platform/hospitals/{id}/model-policy", MODEL_POLICY_IN],
  ["PUT platform/hospitals/{id}/interactive", INTERACTIVE_IN],
  ["PUT platform/hospitals/{id}/notes-input", NOTES_INPUT_IN],
  ["POST platform/team/invites", TEAM_INVITE_IN],
  ["PATCH platform/team/{id}", TEAM_ROLE_IN],
  ["POST platform/legal-holds", PLACE_HOLD_IN],
  ["POST platform/legal-holds/{id}/lift", LIFT_IN],
  [
    "PUT platform/analytics/changes/{id}/follow-up",
    z.strictObject({ note: NOTE.nullable().optional(), version: VERSION }),
  ],
  [
    "DELETE platform/analytics/changes/{id}/follow-up",
    z.strictObject({ version: VERSION }),
  ],
]);

/**
 * The recorded reveal (`getAuditEventPatients`, core openapi 1.19.0): the
 * pids a drill-down entry's list sent. For auditors only, here: a platform
 * admin is refused before anything goes upstream. Its id is core's decimal
 * event id and it takes no query (anything else is 404, as core answers).
 */
const REVEAL = "GET platform/audit/{id}/patients";
const EVENT_ID = /^[1-9][0-9]{0,18}$/;
/** Its reply, exactly: at most 200 pseudonyms, nothing else. */
const REVEAL_REPLY = z.strictObject({
  pseudonyms: z.array(z.string().regex(/^P-[A-Z0-9]{4,12}$/)).max(200),
});
/** The replies read strictly before they reach the browser; anything else is 502. */
const REPLIES: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  [REVEAL, REVEAL_REPLY],
]);

/** The query string as one value per key; a repeated key is refused. */
function queryOf(url: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [k, v] of new URL(url).searchParams) {
    if (Object.hasOwn(out, k)) return null;
    out[k] = v;
  }
  return out;
}

/** Whether the body is JSON matching the schema. */
function bodyMatches(body: string, schema: z.ZodType): boolean {
  try {
    return schema.safeParse(JSON.parse(body)).success;
  } catch {
    return false;
  }
}

const PATTERNS = SHAPES.map(([method, shape]) => ({
  method,
  shape,
  parts: shape.split("/"),
}));

/**
 * Words another shape uses at the same place, by the shape so far: an `{id}`
 * there may not be one of them (`platform/team/invites` is never a member).
 */
const RESERVED = new Map<string, Set<string>>();
for (const { parts } of PATTERNS)
  parts.forEach((part, i) => {
    if (part === "{id}") return;
    const before = parts.slice(0, i).join("/");
    RESERVED.set(before, (RESERVED.get(before) ?? new Set()).add(part));
  });

/** The listed shape this call matches, as `METHOD shape`, or null. */
function shapeOf(method: string, path: string[]): string | null {
  const match = PATTERNS.find(
    (p) =>
      p.method === method &&
      p.parts.length === path.length &&
      p.parts.every((part, i) => {
        const seg = path[i]!;
        if (part !== "{id}") return part === seg;
        const taken = RESERVED.get(p.parts.slice(0, i).join("/"));
        return ID.test(seg) && !taken?.has(seg);
      }),
  );
  return match ? `${match.method} ${match.shape}` : null;
}

/**
 * Core's new backup code, once a backup code was spent on this call: the
 * one upstream header passed to the page, on any reply (core sends it on a
 * refusal too when the code was spent first), only in the code's exact
 * shape (anything else is dropped). Never logged; every reply is no-store.
 */
function withNewBackupCode(upstream: Response, out: Response): Response {
  const code = readBackupCode(upstream.headers.get(NEW_BACKUP_CODE_HEADER));
  if (code) {
    out.headers.set(NEW_BACKUP_CODE_HEADER, code);
    out.headers.set("Cache-Control", "no-store");
  }
  return out;
}

/**
 * The problem body sent back: only the code, plus who blocks a removal, and
 * how many entries an export would hold.
 */
function problem(status: number, p: Record<string, unknown> | null) {
  const code = typeof p?.code === "string" ? p.code : "error";
  if (status === 409 && code === "blocked" && Array.isArray(p?.blocking))
    return { code, blocking: p.blocking };
  if (
    status === 422 &&
    code === "too_many_rows" &&
    typeof p?.rows === "number" &&
    Number.isSafeInteger(p.rows) &&
    p.rows >= 0
  )
    return { code, rows: p.rows };
  return { code };
}

/**
 * Same-origin proxy for the platform API: adds the token the browser never
 * sees. Every check runs before anything goes upstream.
 */
async function handle(req: Request, ctx: RouteContext<"/api/v1/[...path]">) {
  const { path } = await ctx.params;
  const method = req.method;
  // 1. Only the listed shapes (method and path).
  const shape = shapeOf(method, path);
  if (shape === null) return json(404, { code: "not_found" });
  // 1b. Analysis is dark until it is signed off, before anyone is asked.
  if (SIGNED_OFF_GATE.has(shape) && !analysisSignedOff())
    return json(404, { code: "not_found" });
  // 2. Writes must come from this app's pages.
  if (method !== "GET" && !sameOrigin(req)) return forbidden();
  // 3. A live session, else it's over (an idle token only revokes itself).
  let s = await readSession();
  if (!s) {
    await endSession();
    return sessionExpired();
  }
  // 4. No first sign-in steps still owed (password, terms, two-step).
  if (s.steps.length !== 0) return forbidden();
  // 5. Two-step is always on for platform accounts.
  if (s.user.mfaEnabled !== true) return json(403, { code: "mfa_required" });
  // 6. A platform role.
  const roles = s.user.roles;
  if (!Array.isArray(roles) || roles.length === 0) return forbidden();
  // 6b. Analysis is for platform admins: an auditor never reaches upstream.
  if (ADMIN_ONLY_READS.has(shape) && !roles.includes("platform_admin"))
    return forbidden();
  // 6c. The reveal: an auditor's, for one decimal entry id, with no query.
  if (shape === REVEAL) {
    if (!EVENT_ID.test(path[2] ?? "") || new URL(req.url).search !== "")
      return json(404, { code: "not_found" });
    if (!roles.includes("auditor")) return forbidden();
  }
  // 7. Auditors only read, except their own read state (AUDITOR_WRITES).
  if (
    method !== "GET" &&
    !roles.includes("platform_admin") &&
    !(roles.includes("auditor") && AUDITOR_WRITES.has(shape))
  )
    return forbidden();

  // A background GET (a poll, not the person) is read and checked like any
  // other, but leaves the idle clock alone. Writes ignore the header. It is
  // never forwarded: only the headers listed below go upstream.
  const background =
    method === "GET" && req.headers.get("x-mhai-background") === "1";
  if (!background) {
    // Null: core refused to renew (the session ended there); cookie cleared.
    const active = await activeSession(s);
    if (!active) return sessionExpired();
    s = active;
  }
  if (s.expiresAt - Date.now() < refreshWithinMs()) s = await refreshSession(s);

  const body = method === "GET" ? undefined : await req.text();
  if (body && Buffer.byteLength(body) > MAX_BODY)
    return json(413, { code: "too_large" });
  // 8. The analytics query strings, and the bodies above, strictly.
  const querySchema = QUERIES.get(shape);
  if (querySchema) {
    const q = queryOf(req.url);
    if (!q || !querySchema.safeParse(q).success)
      return json(422, { code: "validation_failed" });
  }
  const bodySchema = BODIES.get(shape);
  if (bodySchema && !bodyMatches(body ?? "", bodySchema))
    return json(422, { code: "validation_failed" });

  const file = FILES.get(shape) ?? null;
  const key = req.headers.get("idempotency-key");
  // Only reads carry filters; a write's query string is never forwarded.
  const search = method === "GET" ? new URL(req.url).search : "";
  const url = `${apiBase()}/${path.map(encodeURIComponent).join("/")}${search}`;
  let res: Response;
  try {
    res = await platformFetch(url, {
      method,
      headers: {
        Accept: file ? file.types.join(", ") : "application/json",
        Authorization: `Bearer ${s.token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(key && IDEMPOTENCY_KEY.test(key) ? { "Idempotency-Key": key } : {}),
      },
      body: body || undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      timeoutMs: TIMEOUT_MS,
      cache: "no-store",
    });
  } catch {
    return json(503, { code: "unavailable" });
  }
  if (res.status === 401) {
    // Upstream already rejected the token: nothing to revoke.
    await clearSession();
    return sessionExpired();
  }
  if (!res.ok) {
    // Never echo upstream error text.
    const p = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    return withNewBackupCode(res, json(res.status, problem(res.status, p)));
  }
  const reply = REPLIES.get(shape);
  if (reply) {
    const parsed = reply.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success)
      return withNewBackupCode(res, json(502, { code: "bad_gateway" }));
    return withNewBackupCode(
      res,
      new Response(JSON.stringify(parsed.data), {
        status: res.status,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      }),
    );
  }
  const type = res.headers.get("Content-Type") ?? "application/json";
  // A file is passed through only as a type its shape allows.
  if (file && !file.types.includes(type.split(";")[0]!.trim().toLowerCase())) {
    await res.body?.cancel().catch(() => {});
    return withNewBackupCode(res, json(502, { code: "bad_gateway" }));
  }
  return withNewBackupCode(
    res,
    new Response(res.body, {
      status: res.status,
      headers: {
        "Content-Type": type,
        "Cache-Control": "no-store",
        // A page is shown, never saved or sniffed as anything else.
        ...(file?.inline
          ? {
              "Content-Disposition": "inline",
              "X-Content-Type-Options": "nosniff",
            }
          : {}),
      },
    }),
  );
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;

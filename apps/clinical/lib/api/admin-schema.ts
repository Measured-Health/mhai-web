// The hospital admin replies as core OpenAPI 1.33.0 (settings: 1.51.0) sends them (`StaffOut`,
// `HospitalSettingsOut`, `HospitalUsageOut`, `HospitalActivityPage`), read
// strictly: every field core sends, of the type and in the range it says,
// and nothing else. A reply that doesn't match is a failed read, never a
// guess (secure-build: fail-closed readers). Ids stay opaque strings.
import { z } from "zod";
import {
  INTERACTIVE_LIMITS,
  interactiveField,
  type HospitalSettingsOut,
  type InteractiveCeilings,
  type InteractiveLimits,
  type InteractivePosition,
} from "./admin-contract";

const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const instant = z
  .string()
  .max(35)
  .regex(INSTANT)
  .refine((s) => !Number.isNaN(Date.parse(s)));
const text = (max: number) => z.string().max(max);
const id = z.string().min(1).max(64);
const label = text(200);
const count = z.number().int().min(0);
const PERSON = z.strictObject({ display_name: label });
const ROLE = z.enum(["clinician", "analyst", "hospital_admin"]);

export const STAFF_SCHEMA = z.strictObject({
  id,
  full_name: label,
  display_name: label,
  email: text(320),
  roles: z.array(ROLE).max(3),
  specialty: text(100).nullable(),
  can_review: z.boolean(),
  // Core has no reviewing by specialty yet: always empty.
  review_specialties: z.array(text(100)).max(0),
  // An invite adds no status or issue: it is `invited_at` (core 1.33.0).
  status: z.enum(["active", "deactivated"]),
  issues: z.array(z.enum(["mfa_not_set_up"])).max(1),
  sign_in: z.enum(["sso", "password_mfa", "password"]).nullable(),
  last_active_at: instant.nullable(),
  joined_at: instant.nullable(),
  invited_at: instant.nullable(),
  invite_expires_at: instant.nullable(),
  is_you: z.boolean(),
  version: z.number().int().min(1),
});

export const STAFF_LIST_SCHEMA = z.array(STAFF_SCHEMA).max(5000);

/**
 * A link to this app's own address, absolute (http or https) or relative to
 * it ("/reset-password?token=..."). Never `//host`, `javascript:` or a
 * backslash trick.
 */
const LINK_URL = z
  .string()
  .min(2)
  .max(2048)
  .refine((u) =>
    u.startsWith("/")
      ? !u.startsWith("//") && !u.includes("\\")
      : /^https?:\/\/[^\s/\\]+(\/[^\s\\]*)?$/.test(u),
  )
  .refine((u) => !/\s/.test(u));

export const LINK_SCHEMA = z.strictObject({
  url: LINK_URL,
  expires_at: instant,
});

/** Core's `StaffWithLinkOut`: a person, and the demo's link or null. */
export const STAFF_WITH_LINK_SCHEMA = z.strictObject({
  ...STAFF_SCHEMA.shape,
  link: LINK_SCHEMA.nullable(),
});

export const INVITE_OUT_SCHEMA = z.strictObject({
  invited: z.array(STAFF_WITH_LINK_SCHEMA).max(200),
  skipped: z
    .array(
      z.strictObject({
        email: text(320),
        reason: z.enum([
          "already_staff",
          "not_available",
          "invalid_email",
          "duplicate",
        ]),
      }),
    )
    .max(200),
});

const CHOICES = z.array(z.number().int().min(0)).max(50);
const IC_POSITION = z.enum([
  "off",
  "shadow",
  "clarify",
  "clarify_and_follow_ups",
] satisfies InteractivePosition[]);
const IC_VALUE = z.number().int().min(0).max(1000);
const IC_LIMITS = z.strictObject({
  follow_ups: IC_VALUE,
  clarify_rounds: IC_VALUE,
  clarify_items: IC_VALUE,
  open_hours: IC_VALUE,
  turns_per_hour: IC_VALUE,
});
const IC_CEILINGS = z.strictObject({
  follow_ups: IC_VALUE.nullable(),
  clarify_rounds: IC_VALUE.nullable(),
  clarify_items: IC_VALUE.nullable(),
  open_hours: IC_VALUE.nullable(),
  turns_per_hour: IC_VALUE.nullable(),
});

/**
 * The position in force, as core derives it (design §3.3, §11): a cloud
 * route caps anything above `shadow` at `shadow`.
 */
export const effectivePosition = (
  position: InteractivePosition,
  cloud: boolean,
): InteractivePosition =>
  cloud && (position === "clarify" || position === "clarify_and_follow_ups")
    ? "shadow"
    : position;

/** Each limit in force is the lower of the choice and its ceiling (§19.3). */
export const effectiveLimits = (
  limits: InteractiveLimits,
  ceilings: InteractiveCeilings,
): InteractiveLimits =>
  Object.fromEntries(
    INTERACTIVE_LIMITS.map((k) => {
      const c = ceilings[k];
      return [k, c === null ? limits[k] : Math.min(limits[k], c)];
    }),
  ) as InteractiveLimits;

/**
 * Core 1.51.0's `interactive`, read strictly: a reply whose parts don't
 * agree (a position in force that isn't the stored one capped by the route,
 * "available" while off, a limit in force that isn't the lower of the
 * choice and the ceiling) is refused, never shown in part.
 */
export const INTERACTIVE_SCHEMA = z
  .strictObject({
    available: z.boolean(),
    position: IC_POSITION,
    effective_position: IC_POSITION,
    cloud_route: z.boolean(),
    limits: IC_LIMITS,
    effective: IC_LIMITS,
    ceilings: IC_CEILINGS,
  })
  .refine(
    (v) =>
      v.effective_position === effectivePosition(v.position, v.cloud_route),
  )
  .refine((v) => !v.available || v.effective_position !== "off")
  .refine((v) => {
    const e = effectiveLimits(v.limits, v.ceilings);
    return INTERACTIVE_LIMITS.every((k) => v.effective[k] === e[k]);
  });

const SETTINGS_BASE = {
  hospital_name: label,
  review_overdue_hours: z.number().int().min(0),
  reviewers_share_specialty: z.boolean(),
  require_mfa_for_clinicians: z.boolean(),
  idle_timeout_minutes: z.number().int().min(0),
  allow_trust_device: z.boolean(),
  sso: z.strictObject({
    status: z.enum(["connected", "not_set_up", "error"]),
    domain: text(255).nullable(),
  }),
  allowed_email_domains: z.array(text(255)).max(100),
  specialties: z.array(text(100)).max(500),
  version: z.number().int().min(1),
};
const BASE_LIMITS = {
  review_overdue_hours: CHOICES,
  idle_timeout_minutes: CHOICES,
};

const IC_FIELDS = INTERACTIVE_LIMITS.map(interactiveField);

/**
 * The `interactive` part with its five choice lists, read strictly: each
 * saved limit is one of its choices and each ceiling is one too.
 */
const INTERACTIVE_PART = z
  .strictObject({
    choices: z.strictObject({
      interactive_follow_ups: CHOICES.min(1),
      interactive_clarify_rounds: CHOICES.min(1),
      interactive_clarify_items: CHOICES.min(1),
      interactive_open_hours: CHOICES.min(1),
      interactive_turns_per_hour: CHOICES.min(1),
    }),
    interactive: INTERACTIVE_SCHEMA,
  })
  .refine((v) =>
    INTERACTIVE_LIMITS.every((k) => {
      const choices = v.choices[interactiveField(k)];
      const c = v.interactive.ceilings[k];
      return (
        choices.includes(v.interactive.limits[k]) &&
        (c === null || choices.includes(c))
      );
    }),
  );

/** "Paste your clinical notes" in Settings (core 1.54.0): `{enabled}` only. */
const NOTES_INPUT_SCHEMA = z.strictObject({ enabled: z.boolean() });

/**
 * `HospitalSettingsOut`. The rest of Settings is read strictly as before.
 * Core 1.51.0's `interactive` and its five `interactive_*` choice lists are
 * read on their own: an older core sends none of them (`interactive` is
 * left out); a part that is half there, inconsistent or of a shape this app
 * doesn't know reads as `interactive: null` ("status unavailable"), never
 * shown in part, and never hides the rest of Settings.
 */
export const SETTINGS_SCHEMA = z
  .strictObject({
    ...SETTINGS_BASE,
    limits: z.strictObject({
      ...BASE_LIMITS,
      interactive_follow_ups: z.unknown().optional(),
      interactive_clarify_rounds: z.unknown().optional(),
      interactive_clarify_items: z.unknown().optional(),
      interactive_open_hours: z.unknown().optional(),
      interactive_turns_per_hour: z.unknown().optional(),
    }),
    interactive: z.unknown().optional(),
    notes_input: z.unknown().optional(),
  })
  .transform(
    ({ limits, interactive, notes_input, ...rest }): HospitalSettingsOut => {
      // Core 1.54.0's "Paste your clinical notes", read on its own like
      // `interactive`: left out by an older core, null when unreadable.
      const notes =
        notes_input === undefined
          ? {}
          : {
              notes_input:
                NOTES_INPUT_SCHEMA.safeParse(notes_input).data ?? null,
            };
      const base = {
        review_overdue_hours: limits.review_overdue_hours,
        idle_timeout_minutes: limits.idle_timeout_minutes,
      };
      const choices = Object.fromEntries(IC_FIELDS.map((f) => [f, limits[f]]));
      // An older core: none of it.
      if (
        interactive === undefined &&
        IC_FIELDS.every((f) => limits[f] === undefined)
      )
        return { ...rest, ...notes, limits: base };
      const part = INTERACTIVE_PART.safeParse({ choices, interactive });
      if (!part.success)
        return { ...rest, ...notes, limits: base, interactive: null };
      return {
        ...rest,
        ...notes,
        limits: { ...base, ...part.data.choices },
        interactive: part.data.interactive,
      };
    },
  );

const GUARDED = z
  .strictObject({ value: count.nullable(), suppressed: z.boolean() })
  // Hidden is always `{value: null, suppressed: true}`; a shown count is never null.
  .refine((g) => (g.suppressed ? g.value === null : g.value !== null));
const set = <K extends string>(keys: readonly [K, ...K[]]) =>
  z.strictObject(
    Object.fromEntries(keys.map((k) => [k, GUARDED])) as Record<
      K,
      typeof GUARDED
    >,
  );

export const SEVERITIES = ["critical", "urgent", "info"] as const;
export const CATEGORIES = [
  "blood_chemistry",
  "blood_count",
  "kidney_function",
  "blood_gases_lactate",
  "heart_markers",
  "blood_sugar",
  "vital_signs",
  "infection_markers",
] as const;
export const ROUTES = ["queue", "named"] as const;
export const HANDLING = [
  "open",
  "acknowledged",
  "dismissed",
  "withdrawn",
] as const;

export const USAGE_ALERTS_SCHEMA = z.strictObject({
  total: GUARDED,
  by_severity: set(SEVERITIES),
  by_category: set(CATEGORIES),
  by_route: set(ROUTES),
  by_handling: set(HANDLING),
});

export const USAGE_SCHEMA = z.strictObject({
  period: z.enum(["this_month", "last_month", "last_90_days"]),
  from: instant,
  to: instant,
  consultations: count,
  active_clinicians: count,
  agreement_rate: z.number().min(0).max(1).nullable(),
  median_review_hours: z.number().min(0).nullable(),
  confidence: z.strictObject({
    high: count,
    caution: count,
    review: count,
    failed: count,
  }),
  by_specialty: z
    .array(z.strictObject({ specialty: text(100), consultations: count }))
    .max(20),
  alerts: z
    .union([
      USAGE_ALERTS_SCHEMA,
      z.strictObject({ unavailable: z.literal(true) }),
    ])
    .nullable(),
});

export const ACTIVITY_EVENT_SCHEMA = z.strictObject({
  id,
  at: instant,
  type: z.enum([
    "sign_in",
    "consultation",
    "feedback",
    "review",
    "account",
    "admin",
    "security",
  ]),
  // Unknown kinds are tolerated and shown generically.
  kind: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  actor: PERSON.nullable(),
  target: PERSON.nullable(),
  specialty: text(100).nullable(),
  confidence: z.enum(["high", "caution", "review", "failed"]).nullable(),
  // Always null from core (1.24.0).
  device: z.null(),
  count: z.null(),
  flag: z.enum(["policy", "alert"]).nullable(),
});

export const ACTIVITY_PAGE_SCHEMA = z.strictObject({
  events: z.array(ACTIVITY_EVENT_SCHEMA).max(100),
  next_cursor: text(512).nullable(),
});

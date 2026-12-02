// A hospital's interactive consultations (core openapi 1.51.0,
// `HospitalInteractive`; owner's decisions of 2 Dec 2026): follow-up
// questions and MHAI asking for missing details. On by default for every
// hospital; platform admins set the position, the hospital's five limits and
// the ceilings its admin can't exceed. Anything raised needs the person's
// step-up code; a change that only lowers needs none. Auditors read it.
import { z } from "zod";
import { ApiError } from "@mhai/api-client/errors";
import type { StepUp, WriteOpts } from "./contract";

export type InteractivePosition =
  "off" | "shadow" | "clarify" | "clarify_and_follow_ups";
/** Lowest to highest: a later one is a raise. */
export const POSITIONS: readonly InteractivePosition[] = [
  "off",
  "shadow",
  "clarify",
  "clarify_and_follow_ups",
];

export const LIMITS = [
  "follow_ups",
  "clarify_rounds",
  "clarify_items",
  "open_hours",
  "turns_per_hour",
] as const;
export type InteractiveLimit = (typeof LIMITS)[number];
export type InteractiveLimits = Record<InteractiveLimit, number>;
/** null: no ceiling beyond the choices. */
export type InteractiveCeilings = Record<InteractiveLimit, number | null>;

/** The design's defaults (§4.5), which apply while a hospital has no settings. */
export const DEFAULT_LIMITS: InteractiveLimits = {
  follow_ups: 5,
  clarify_rounds: 2,
  clarify_items: 3,
  open_hours: 12,
  turns_per_hour: 30,
};

export type HospitalInteractive = {
  hospital_id: string;
  /** The deployment switch is on and the position in force isn't off. */
  available: boolean;
  position: InteractivePosition;
  /** In force: at most `shadow` while the hospital's route is cloud. */
  effective_position: InteractivePosition;
  cloud_route: boolean;
  /** The hospital's own choices; null when it has no settings yet (the defaults apply). */
  limits: InteractiveLimits | null;
  /** In force: each the lower of the choice and the ceiling. */
  effective: InteractiveLimits;
  ceilings: InteractiveCeilings;
  /** The hospital's settings version; null with `limits`. */
  settings_version: number | null;
  choices: { positions: InteractivePosition[] } & Record<
    InteractiveLimit,
    number[]
  >;
};

/**
 * The PUT: any of the position, limits (with the settings version) and
 * ceilings (null removes one). The code only when something is raised.
 */
export type InteractiveIn = {
  position?: InteractivePosition;
  limits?: Partial<InteractiveLimits>;
  settings_version?: number;
  ceilings?: Partial<InteractiveCeilings>;
} & (StepUp | Record<never, never>);

export interface InteractiveClient {
  /** Platform admins and auditors. 404 when no such hospital. */
  getInteractive(hospitalId: string): Promise<HospitalInteractive>;
  /**
   * Platform admins only. 403 `mfa_required` when something is raised and
   * no code came, 409 `route_unsupported` for a position above shadow on a
   * cloud route, 409 `conflict` when the settings version is stale (or the
   * hospital has no settings yet), 422 on a bad body, 404 when no such
   * hospital, 429 `rate_limited`.
   */
  setInteractive(
    hospitalId: string,
    body: InteractiveIn,
    opts: WriteOpts,
  ): Promise<HospitalInteractive>;
}

/** The position in force: a cloud route caps it at shadow (design §11). */
export const effectivePosition = (
  p: InteractivePosition,
  cloud: boolean,
): InteractivePosition =>
  cloud && (p === "clarify" || p === "clarify_and_follow_ups") ? "shadow" : p;

/** Each limit in force is the lower of the value and its ceiling (§19.3). */
export const effectiveLimits = (
  limits: InteractiveLimits,
  ceilings: InteractiveCeilings,
): InteractiveLimits =>
  Object.fromEntries(
    LIMITS.map((k) => {
      const c = ceilings[k];
      return [k, c === null ? limits[k] : Math.min(limits[k], c)];
    }),
  ) as InteractiveLimits;

/**
 * Whether a PUT raises anything against what's stored, as core decides it:
 * a higher position, a higher limit, a higher or removed ceiling. Only then
 * is a code needed.
 */
export function raises(cur: HospitalInteractive, b: InteractiveIn): boolean {
  if (
    b.position !== undefined &&
    POSITIONS.indexOf(b.position) > POSITIONS.indexOf(cur.position)
  )
    return true;
  const limits = cur.limits ?? DEFAULT_LIMITS;
  for (const k of LIMITS) {
    const v = b.limits?.[k];
    if (v !== undefined && v > limits[k]) return true;
  }
  for (const k of LIMITS) {
    if (!b.ceilings || !(k in b.ceilings)) continue;
    const next = b.ceilings[k] ?? null;
    const old = cur.ceilings[k];
    if (next === old) continue;
    if (next === null || (old !== null && next > old)) return true;
  }
  return false;
}

const POSITION = z.enum([
  "off",
  "shadow",
  "clarify",
  "clarify_and_follow_ups",
] satisfies InteractivePosition[]);
const VALUE = z.number().int().min(0).max(1000);
const LIMITS_SCHEMA = z.strictObject({
  follow_ups: VALUE,
  clarify_rounds: VALUE,
  clarify_items: VALUE,
  open_hours: VALUE,
  turns_per_hour: VALUE,
});
const CEILINGS_SCHEMA = z.strictObject({
  follow_ups: VALUE.nullable(),
  clarify_rounds: VALUE.nullable(),
  clarify_items: VALUE.nullable(),
  open_hours: VALUE.nullable(),
  turns_per_hour: VALUE.nullable(),
});
const CHOICES = z.array(VALUE).min(1).max(20);

/** `HospitalInteractive` as core sends it: these keys and no others. */
const HOSPITAL_INTERACTIVE = z
  .strictObject({
    hospital_id: z.string().min(1).max(64),
    available: z.boolean(),
    position: POSITION,
    effective_position: POSITION,
    cloud_route: z.boolean(),
    limits: LIMITS_SCHEMA.nullable(),
    effective: LIMITS_SCHEMA,
    ceilings: CEILINGS_SCHEMA,
    settings_version: z
      .number()
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
    choices: z.strictObject({
      positions: z.array(POSITION).min(1).max(4),
      follow_ups: CHOICES,
      clarify_rounds: CHOICES,
      clarify_items: CHOICES,
      open_hours: CHOICES,
      turns_per_hour: CHOICES,
    }),
  })
  // The position in force is the stored one, capped by the route.
  .refine(
    (v) =>
      v.effective_position === effectivePosition(v.position, v.cloud_route),
  )
  .refine((v) => !v.available || v.effective_position !== "off")
  // A version exactly when the hospital has settings.
  .refine((v) => (v.limits === null) === (v.settings_version === null))
  // Every value is one of its choices.
  .refine(
    (v) =>
      v.choices.positions.includes(v.position) &&
      LIMITS.every((k) => {
        const c = v.ceilings[k];
        return (
          (v.limits === null || v.choices[k].includes(v.limits[k])) &&
          (c === null || v.choices[k].includes(c))
        );
      }),
  )
  // Each limit in force is the lower of the value and its ceiling.
  .refine((v) => {
    const e = effectiveLimits(v.limits ?? DEFAULT_LIMITS, v.ceilings);
    return LIMITS.every((k) => v.effective[k] === e[k]);
  });

/**
 * Reads a reply, failing closed: an extra or missing key, an unknown
 * position, parts that disagree, a value that isn't one of its choices, or
 * another hospital's id is 502 `bad_gateway`, never shown in part.
 */
export function readHospitalInteractive(
  v: unknown,
  hospitalId: string,
): HospitalInteractive {
  const r = HOSPITAL_INTERACTIVE.safeParse(v);
  if (!r.success || r.data.hospital_id !== hospitalId)
    throw new ApiError(502, "bad_gateway");
  return r.data;
}

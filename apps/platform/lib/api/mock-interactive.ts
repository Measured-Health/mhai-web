// The demo's interactive consultation settings (core 1.51.0), built on the
// mock core. Memory only. It refuses what core refuses, in core's order: the
// body (422), the hospital (404), a position above shadow on a cloud route
// (409 route_unsupported), the code when something is raised (403
// mfa_required / mfa_invalid), then a stale settings version (409 conflict).
// Sample data only.
import { ApiError } from "@mhai/api-client/errors";
import {
  LIMITS,
  POSITIONS,
  raises,
  type HospitalInteractive,
  type InteractiveCeilings,
  type InteractiveClient,
  type InteractiveIn,
  type InteractiveLimits,
  type InteractivePosition,
} from "./interactive-contract";
import {
  INTERACTIVE_CHOICES,
  NO_CEILINGS,
  sampleInteractive,
} from "./interactive-fixtures";
import type { MockCore } from "./mock";

/** The model policy mock's answer to "is this hospital on a cloud route?". */
export const SHARED_CLOUD_ROUTE = "cloud_route";
export type SharedCloudRoute = (hospitalId: string) => boolean;

const fail = (status: number, code: string): never => {
  throw new ApiError(status, code);
};
const invalid = (): never => fail(422, "validation_failed");

type Stored = {
  position: InteractivePosition;
  /** null: the hospital has no settings yet (the defaults apply). */
  limits: InteractiveLimits | null;
  ceilings: InteractiveCeilings;
  version: number | null;
};

/** The body as core checks it, else 422. */
function readBody(body: unknown): InteractiveIn {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return invalid();
  const b = body as Record<string, unknown>;
  const known = new Set([
    "position",
    "limits",
    "ceilings",
    "settings_version",
    "mfa_code",
    "backup_code",
  ]);
  if (Object.keys(b).some((k) => !known.has(k))) invalid();
  const out: InteractiveIn = {};
  if (b.position !== undefined) {
    if (!POSITIONS.includes(b.position as InteractivePosition)) invalid();
    out.position = b.position as InteractivePosition;
  }
  const choices = INTERACTIVE_CHOICES;
  const part = (v: unknown, nullable: boolean) => {
    if (v === undefined) return undefined;
    if (typeof v !== "object" || v === null || Array.isArray(v))
      return invalid();
    const r: Record<string, number | null> = {};
    for (const [k, x] of Object.entries(v)) {
      if (!(LIMITS as readonly string[]).includes(k)) invalid();
      if (x === null && nullable) r[k] = null;
      else if (
        typeof x !== "number" ||
        !choices[k as (typeof LIMITS)[number]].includes(x)
      )
        invalid();
      else r[k] = x;
    }
    return r;
  };
  const limits = part(b.limits, false);
  if (limits && Object.keys(limits).length) {
    const v = b.settings_version;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) invalid();
    out.limits = limits as Partial<InteractiveLimits>;
    out.settings_version = v as number;
  }
  const ceilings = part(b.ceilings, true);
  if (ceilings && Object.keys(ceilings).length)
    out.ceilings = ceilings as Partial<InteractiveCeilings>;
  if (!out.position && !out.limits && !out.ceilings) invalid();
  return out;
}

export function interactiveMock(core: MockCore): InteractiveClient {
  // On by default (owner, 2 Dec 2026). Northgate has ceilings, so its admin
  // can't raise follow-ups past 3; Hilltop has never saved settings.
  const stored = new Map<string, Stored>([
    [
      "h_northgate",
      {
        position: "clarify_and_follow_ups",
        limits: {
          follow_ups: 3,
          clarify_rounds: 2,
          clarify_items: 3,
          open_hours: 12,
          turns_per_hour: 30,
        },
        ceilings: { ...NO_CEILINGS, follow_ups: 3, open_hours: 12 },
        version: 4,
      },
    ],
    [
      "h_hilltop",
      {
        position: "clarify_and_follow_ups",
        limits: null,
        ceilings: { ...NO_CEILINGS },
        version: null,
      },
    ],
  ]);
  const of = (id: string): Stored =>
    stored.get(id) ?? {
      position: "clarify_and_follow_ups",
      limits: {
        follow_ups: 5,
        clarify_rounds: 2,
        clarify_items: 3,
        open_hours: 12,
        turns_per_hour: 30,
      },
      ceilings: { ...NO_CEILINGS },
      version: 1,
    };
  const cloud = (id: string) =>
    (core.shared[SHARED_CLOUD_ROUTE] as SharedCloudRoute | undefined)?.(id) ??
    false;
  const shown = (id: string): HospitalInteractive => {
    const s = of(id);
    return sampleInteractive(id, {
      position: s.position,
      cloud_route: cloud(id),
      limits: s.limits,
      ceilings: s.ceilings,
      settings_version: s.version ?? undefined,
    });
  };

  return {
    getInteractive: (id) =>
      core.read(() => {
        core.findHospital(id);
        return shown(id);
      }),

    setInteractive: (id, body, opts) =>
      core.write(opts, async (m) => {
        const b = readBody(body);
        core.findHospital(id);
        const cur = shown(id);
        if (
          b.position &&
          cur.cloud_route &&
          POSITIONS.indexOf(b.position) > POSITIONS.indexOf("shadow")
        )
          fail(409, "route_unsupported");
        if (raises(cur, b)) {
          // As core: a raise with no code is 403 mfa_required.
          const sent = body as Record<string, unknown>;
          if (!sent.mfa_code && !sent.backup_code) fail(403, "mfa_required");
          await core.checkCode(m, body);
        }
        const s = of(id);
        if (
          b.limits &&
          (s.version === null || s.version !== b.settings_version)
        )
          fail(409, "conflict");
        const next: Stored = {
          position: b.position ?? s.position,
          limits:
            s.limits && b.limits ? { ...s.limits, ...b.limits } : s.limits,
          ceilings: { ...s.ceilings, ...b.ceilings },
          version: b.limits && s.version !== null ? s.version + 1 : s.version,
        };
        // Core audits it (hospital.interactive_changed); Activity has no
        // line for it yet.
        stored.set(id, next);
        return shown(id);
      }),
  };
}
